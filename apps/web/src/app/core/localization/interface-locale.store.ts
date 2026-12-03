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
import { STORY_LOCALE_CODE } from '../../api/generated/models/story-locale-code-array';
import type { StoryLocaleCode } from '../../api/generated/models/story-locale-code';
import { AuthService } from '../../api/generated/services/auth.service';

export type Messages = Readonly<Record<string, string>>;
type LocaleError = 'catalog' | 'save';
type LocaleState = {
  locale: InterfaceLocaleCode;
  catalogs: Partial<Record<InterfaceLocaleCode, Messages>>;
  switching: boolean;
  error: LocaleError | null;
  readingLocale: StoryLocaleCode | null;
  readingReady: boolean;
  readingSaving: boolean;
  readingError: boolean;
};

const guestKey = 'the_bulgaria_we_lost_interface_locale';
const readingKey = 'the_bulgaria_we_lost_reading_locale';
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
    readingLocale: null,
    readingReady: false,
    readingSaving: false,
    readingError: false,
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
    let readingRequest = 0;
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

    function savedReadingLocale(): StoryLocaleCode | null {
      try {
        const stored = document.defaultView?.localStorage.getItem(readingKey);
        return STORY_LOCALE_CODE.find((code) => code === stored) ?? null;
      } catch {
        return null;
      }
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
      const readOperation = ++readingRequest;
      accountChanged.next();
      retryLocale = undefined;
      let readingLocale = savedReadingLocale();
      patchState(store, {
        switching: false,
        error: null,
        readingLocale,
        readingReady: !account,
        readingSaving: false,
        readingError: false,
      });
      let locale = guestLocale();
      if (account) {
        try {
          const preferences = await firstValueFrom(
            api
              .getLocalePreferences()
              .pipe(timeout(5000), takeUntil(accountChanged), takeUntilDestroyed(destroyRef)),
          );
          readingLocale =
            STORY_LOCALE_CODE.find((code) => code === preferences.readingLocale) ?? null;
          locale = isInterfaceLocale(preferences.interfaceLocale)
            ? preferences.interfaceLocale
            : defaultLocale;
        } catch {
          // Keep the guest preference available while the account API is unreachable.
        }
      }
      if (readOperation === readingRequest && !destroyRef.destroyed) {
        patchState(store, { readingLocale, readingReady: true });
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

    async function selectReading(readingLocale: StoryLocaleCode | null): Promise<void> {
      if (!store.readingReady() || store.readingSaving() || readingLocale === store.readingLocale())
        return;
      const operation = ++readingRequest;
      const account = accountId;
      patchState(store, { readingSaving: true, readingError: false });
      try {
        if (account) {
          await firstValueFrom(
            api
              .updateLocalePreferences({ body: { readingLocale } })
              .pipe(timeout(5000), takeUntil(accountChanged), takeUntilDestroyed(destroyRef)),
          );
        } else if (readingLocale) {
          document.defaultView?.localStorage.setItem(readingKey, readingLocale);
        } else {
          document.defaultView?.localStorage.removeItem(readingKey);
        }
        if (operation === readingRequest && !destroyRef.destroyed)
          patchState(store, { readingLocale });
      } catch {
        if (operation === readingRequest && !destroyRef.destroyed)
          patchState(store, { readingError: true });
      } finally {
        if (operation === readingRequest && !destroyRef.destroyed)
          patchState(store, { readingSaving: false });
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
      selectReading,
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
