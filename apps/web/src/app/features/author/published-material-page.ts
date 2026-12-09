import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NbAuthService } from '@nebular/auth';
import { NbAlertModule, NbButtonModule, NbCardModule } from '@nebular/theme';
import { firstValueFrom } from 'rxjs';
import { AuthoringService } from '../../api/generated/services/authoring.service';
import { PublishingService } from '../../api/generated/services/publishing.service';
import { TranslationsService } from '../../api/generated/services/translations.service';
import { actionError } from '../../core/auth/auth-errors';
import { InterfaceLocaleStore } from '../../core/localization/interface-locale.store';
import { TranslatePipe } from '../../core/localization/translate.pipe';
import { AdSlot } from '../advertising/ad-slot';
import { ArchiveImagePreview } from '../archive/archive-image-preview';
import { ArchiveSeo } from '../archive/archive-seo';
import { MaterialReportForm } from '../moderation/material-report-form';
import {
  StoryLanguages,
  openPreferredStoryLanguage,
  storyDirection,
  storyLocale,
} from '../translations/story-languages';
import { TranslationSelect } from '../translations/translation-select';
import { TranslationText } from '../translations/translation-text';
import { PublishedEpisode } from './published-episode';

@Component({
  imports: [
    AdSlot,
    ArchiveImagePreview,
    RouterLink,
    NbAlertModule,
    NbButtonModule,
    NbCardModule,
    MaterialReportForm,
    PublishedEpisode,
    TranslatePipe,
    TranslationSelect,
    TranslationText,
  ],
  templateUrl: './published-material-page.html',
  styleUrl: './published-material-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PublishedMaterialPage {
  private readonly publishing = inject(PublishingService);
  private readonly translations = inject(TranslationsService);
  private readonly authoring = inject(AuthoringService);
  private readonly router = inject(Router);
  private readonly params = toSignal(inject(ActivatedRoute).paramMap, { requireSync: true });
  private readonly slug = computed(() => this.params().get('slug') ?? '');
  protected readonly requestedLanguage = computed(() => this.params().get('locale'));
  protected readonly preferences = inject(InterfaceLocaleStore);
  protected readonly languages = inject(StoryLanguages);
  protected readonly direction = storyDirection;
  protected readonly signedIn = toSignal(inject(NbAuthService).isAuthenticated());
  protected readonly publication = rxResource({
    params: () => this.slug(),
    stream: ({ params }) => this.publishing.getPublishedMaterial({ slug: params }),
  });
  protected readonly material = computed(() =>
    this.publication.hasValue() ? this.publication.value() : undefined,
  );
  protected readonly publicationRights = computed(() => this.material()?.content.rights);
  protected readonly hasTopics = computed(() => Boolean(this.material()?.content.topicIds?.length));
  protected readonly hasCategories = computed(() =>
    Boolean(this.material()?.content.categoryIds?.length),
  );
  private readonly approvedLanguages = rxResource({
    params: () => this.material()?.slug,
    stream: ({ params: slug }) => this.translations.listPublishedTranslationLanguages({ slug }),
  });
  protected readonly translation = rxResource({
    params: () => {
      const current = this.material();
      const locale = storyLocale(this.requestedLanguage());
      if (current && locale && locale !== storyLocale(current.language)) {
        return { slug: current.slug, locale };
      }
      return undefined;
    },
    stream: ({ params }) => this.translations.getPublishedTranslation(params),
  });
  protected readonly translated = computed(() =>
    this.translation.hasValue() &&
    this.translation.value().locale === storyLocale(this.requestedLanguage())
      ? this.translation.value()
      : undefined,
  );
  protected readonly options = computed(() => {
    const current = this.material();
    if (!current) return [];
    const selected = this.translated()?.locale;
    const available = this.approvedLanguages.hasValue()
      ? this.approvedLanguages.value().locales
      : [];
    const translations = new Set(available);
    if (selected) translations.add(selected);
    return [
      {
        value: '',
        label: this.languages.name(current.language),
        lang: current.language,
      },
      ...[...translations]
        .filter((code) => code !== storyLocale(current.language))
        .map((code) => ({ value: code, label: this.languages.name(code), lang: code })),
    ];
  });
  protected readonly desktopOptions = computed(() => {
    const options = this.options();
    const visible = options.slice(0, 5);
    const selected = options.slice(5).find(({ value }) => value === this.translated()?.locale);
    return selected ? [...visible.slice(0, 4), selected] : visible;
  });
  protected readonly hiddenOptions = computed(() => {
    const visible = new Set(this.desktopOptions().map(({ value }) => value));
    return this.options().filter(({ value }) => !visible.has(value));
  });
  protected readonly mobileOptions = computed(() =>
    this.options().map((option) =>
      option.value
        ? option
        : {
            value: '',
            label: option.label + ' · ' + this.preferences.text('Оригинал'),
          },
    ),
  );
  private readonly followingPreference = computed(
    () => this.router.lastSuccessfulNavigation()?.extras.info === openPreferredStoryLanguage,
  );
  protected readonly unavailableLanguage = computed(() => {
    const material = this.material();
    if (!material) return null;
    const requested = this.requestedLanguage();
    if (requested) {
      if (
        requested.toLowerCase() === material.language.toLowerCase() ||
        this.translation.isLoading() ||
        this.translated()
      ) {
        return null;
      }
      return requested;
    }
    const preference = this.preferences.readingLocale();
    if (
      this.followingPreference() &&
      preference &&
      preference !== storyLocale(material.language) &&
      this.approvedLanguages.hasValue() &&
      !this.approvedLanguages.value().locales.includes(preference)
    ) {
      return preference;
    }
    return null;
  });
  protected readonly temporaryTranslationError = computed(() => {
    const error = this.translation.error();
    return Boolean(error) && (!(error instanceof HttpErrorResponse) || error.status !== 404);
  });
  protected readonly withdrawn = computed(() => {
    const error = this.publication.error();
    return error instanceof HttpErrorResponse && error.status === 404;
  });
  protected readonly loadError = computed(() => {
    if (!this.publication.error()) return '';
    return this.withdrawn()
      ? 'Материалът е свален или вече е недостъпен.'
      : 'Материалът временно не може да се зареди.';
  });
  protected readonly error = signal('');
  protected readonly saving = signal(false);
  protected readonly saved = signal(false);

  protected get returnTo(): string {
    return this.router.url;
  }

  constructor() {
    const seo = inject(ArchiveSeo);
    inject(DestroyRef).onDestroy(() => seo.clear());
    let checkedNavigation = 0;
    effect(() => {
      const navigation = this.router.lastSuccessfulNavigation();
      const original = this.material();
      if (
        !navigation ||
        navigation.id === checkedNavigation ||
        !this.followingPreference() ||
        this.requestedLanguage() ||
        !original ||
        !this.preferences.readingReady()
      ) {
        return;
      }
      const preferred = this.preferences.readingLocale();
      if (!preferred || preferred === storyLocale(original.language)) {
        checkedNavigation = navigation.id;
        return;
      }
      if (!this.approvedLanguages.hasValue()) return;
      checkedNavigation = navigation.id;
      if (this.approvedLanguages.value().locales.includes(preferred)) {
        untracked(() => this.changeLanguage(preferred, true));
      }
    });
    effect(() => {
      if (this.publication.isLoading() || this.translation.isLoading()) return;
      const material = this.material();
      const translated = this.translated();
      const isEpisode = material?.type === 'Episode';
      const original = material?.content;
      const path = '/materials/' + encodeURIComponent(material?.slug ?? this.slug());
      const indexable =
        Boolean(material?.content.rights?.publicDisplayAllowed) &&
        (!this.requestedLanguage() || Boolean(translated));
      const alternates =
        material && indexable
          ? [
              ...this.options().map(({ lang, value }) => ({
                language: lang,
                path: value ? path + '/' + value : path,
              })),
              { language: 'x-default', path },
            ]
          : [];
      const description = translated
        ? translated.content.summary
        : original?.summary || original?.subtitle;
      seo.set(
        translated?.content.title ?? original?.title ?? this.preferences.text('Материал'),
        (
          description?.trim() ||
          this.preferences.text(
            isEpisode ? 'Епизод от българския архив.' : 'Материал от българския архив.',
          )
        ).slice(0, 160),
        translated ? path + '/' + translated.locale : path,
        indexable,
        isEpisode ? '/assets/episode-share.png' : undefined,
        alternates,
      );
    });
    effect(() => {
      this.slug();
      this.saved.set(false);
      this.error.set('');
    });
  }

  protected languageLink(slug: string, value: string): string[] {
    return value ? ['/materials', slug, value] : ['/materials', slug];
  }

  protected changeLanguage(value: string, replaceUrl = false): void {
    void this.router.navigate(this.languageLink(this.slug(), value), {
      queryParamsHandling: 'preserve',
      preserveFragment: true,
      replaceUrl,
    });
  }

  protected async save(id: string): Promise<void> {
    if (this.saving()) return;
    this.error.set('');
    this.saving.set(true);
    try {
      await firstValueFrom(this.authoring.saveMaterial({ id }));
      this.saved.set(true);
    } catch (error: unknown) {
      this.error.set(
        error instanceof HttpErrorResponse && error.status === 401
          ? 'Сесията изтече. Влез отново, за да запазиш материала.'
          : actionError(error, 'Материалът не можа да се запази.'),
      );
    } finally {
      this.saving.set(false);
    }
  }
}
