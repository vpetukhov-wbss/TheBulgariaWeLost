import { DOCUMENT, DestroyRef, computed, effect, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NbAuthOAuth2JWTToken, NbAuthService } from '@nebular/auth';
import {
  patchState,
  signalStore,
  withComputed,
  withHooks,
  withMethods,
  withState,
} from '@ngrx/signals';
import { distinctUntilChanged, firstValueFrom, map, Subject, takeUntil, timeout } from 'rxjs';
import { INTERFACE_LOCALE_CODE } from '../../api/generated/models/interface-locale-code-array';
import type { InterfaceLocaleCode } from '../../api/generated/models/interface-locale-code';
import { AuthService } from '../../api/generated/services/auth.service';

export type Messages = Readonly<Record<string, string>>;
type LocaleError = 'catalog' | 'save';
type LocaleState = {
  locale: InterfaceLocaleCode;
  catalogs: Partial<Record<InterfaceLocaleCode, Messages>>;
  switching: boolean;
  error: LocaleError | null;
};

const guestKey = 'the_bulgaria_we_lost_interface_locale';
const defaultLocale: InterfaceLocaleCode = 'bg';
const emptyCatalog: Messages = {};

function isInterfaceLocale(value: unknown): value is InterfaceLocaleCode {
  return INTERFACE_LOCALE_CODE.some((locale) => locale === value);
}

export const InterfaceLocaleStore = signalStore(
  { providedIn: 'root' },
  withState<LocaleState>({
    locale: defaultLocale,
    catalogs: {},
    switching: false,
    error: null,
  }),
  withComputed(({ locale, catalogs }) => ({
    messages: computed(() => catalogs()[locale()] ?? emptyCatalog),
  })),
  withMethods((store) => {
    const api = inject(AuthService);
    const auth = inject(NbAuthService);
    const document = inject(DOCUMENT);
    const destroyRef = inject(DestroyRef);
    const accountChanged = new Subject<void>();
    let accountId: string | null = null;
    let request = 0;
    let retryLocale: InterfaceLocaleCode | undefined;

    function guestLocale(): InterfaceLocaleCode {
      try {
        const stored = document.defaultView?.localStorage.getItem(guestKey);
        if (isInterfaceLocale(stored)) return stored;
      } catch {
        // The default also works when storage is disabled.
      }
      return defaultLocale;
    }

    async function activate(locale: InterfaceLocaleCode, operation: number): Promise<boolean> {
      if (locale === 'en' && !store.catalogs().en) {
        const { english } = await import('./messages.en');
        if (operation !== request || destroyRef.destroyed) return false;
        patchState(store, ({ catalogs }) => ({ catalogs: { ...catalogs, en: english } }));
      }
      if (operation !== request || destroyRef.destroyed) return false;
      patchState(store, { locale });
      return true;
    }

    async function restore(account: string | null): Promise<void> {
      accountId = account;
      const operation = ++request;
      accountChanged.next();
      retryLocale = undefined;
      patchState(store, { switching: false, error: null });
      let locale = guestLocale();
      if (account) {
        try {
          const preferences = await firstValueFrom(
            api
              .getLocalePreferences()
              .pipe(timeout(5000), takeUntil(accountChanged), takeUntilDestroyed(destroyRef)),
          );
          locale = isInterfaceLocale(preferences.interfaceLocale)
            ? preferences.interfaceLocale
            : defaultLocale;
        } catch {
          // Keep the guest preference available while the account API is unreachable.
        }
      }
      if (operation !== request || destroyRef.destroyed) return;
      try {
        await activate(locale, operation);
      } catch {
        if (operation !== request || destroyRef.destroyed) return;
        retryLocale = locale;
        patchState(store, { locale: defaultLocale, error: 'catalog' });
      }
    }

    async function select(value: string): Promise<void> {
      if (!isInterfaceLocale(value) || store.switching()) return;
      const operation = ++request;
      const account = accountId;
      patchState(store, { switching: true, error: null });
      let activated = false;
      try {
        activated = await activate(value, operation);
        if (!activated || operation !== request || destroyRef.destroyed) return;
        if (account) {
          await firstValueFrom(
            api
              .updateLocalePreferences({ body: { interfaceLocale: value } })
              .pipe(timeout(5000), takeUntil(accountChanged), takeUntilDestroyed(destroyRef)),
          );
        } else {
          document.defaultView?.localStorage.setItem(guestKey, value);
        }
      } catch {
        if (operation === request && !destroyRef.destroyed) {
          retryLocale = value;
          patchState(store, { error: activated ? 'save' : 'catalog' });
        }
      } finally {
        if (operation === request && !destroyRef.destroyed) {
          patchState(store, { switching: false });
        }
      }
    }

    return {
      initialize(): void {
        auth
          .onTokenChange()
          .pipe(
            map((token) => {
              const claims: unknown =
                token instanceof NbAuthOAuth2JWTToken ? token.getAccessTokenPayload() : null;
              return claims &&
                typeof claims === 'object' &&
                'id' in claims &&
                typeof claims.id === 'string'
                ? claims.id
                : null;
            }),
            distinctUntilChanged(),
            takeUntilDestroyed(destroyRef),
          )
          .subscribe((account) => {
            void restore(account);
          });
      },
      select,
      retry(): void {
        if (retryLocale) void select(retryLocale);
      },
      text(source: string | null | undefined, values?: readonly unknown[]): string {
        if (!source) return '';
        const key = source.trim();
        const messages = store.messages();
        const localized =
          Object.hasOwn(messages, key) && key ? source.replace(key, () => messages[key]) : source;
        if (!values) return localized;
        return localized.replace(/\{(\d+)\}/g, (_match, index: string) => {
          const value = values[Number(index)];
          return value == null ? '' : String(value);
        });
      },
    };
  }),
  withHooks({
    onInit(store) {
      const document = inject(DOCUMENT);
      effect(() => {
        document.documentElement.lang = store.locale();
      });
      store.initialize();
    },
  }),
);
