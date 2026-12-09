import { NgTemplateOutlet } from '@angular/common';
import { StoryLanguages, storyLocale } from '../translations/story-languages';
import { TranslatePipe } from '../../core/localization/translate.pipe';
import { InterfaceLocaleStore } from '../../core/localization/interface-locale.store';
import { AdSlot } from '../advertising/ad-slot';
import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NbAlertModule, NbButtonModule, NbIconModule, NbInputModule } from '@nebular/theme';
import type { SearchArchive$Params } from '../../api/generated/fn/archive-search/search-archive';
import { ArchiveSearchService } from '../../api/generated/services/archive-search.service';
import { CatalogService } from '../../api/generated/services/catalog.service';
import { ArchiveResultCard } from './archive-result-card';
import type { archiveMaterialTypes } from './archive-result-card';
import { ArchiveSeo } from './archive-seo';

const groups = { topics: 'Теми', categories: 'Категории', places: 'Локации' } as const;
type Kind = keyof typeof groups;
const filterLabels = {
  Story: 'Лични истории',
  Document: 'Документи',
  PhotoEssay: 'Снимки',
  Episode: 'Епизоди',
} as const satisfies Record<keyof typeof archiveMaterialTypes, string>;
type MaterialType = keyof typeof filterLabels;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validYear(input: string | null): number | undefined {
  const value = Number(input);
  return Number.isInteger(value) && value >= 1 && value <= 9999 ? value : undefined;
}

@Component({
  imports: [
    AdSlot,
    NgTemplateOutlet,
    RouterLink,
    NbAlertModule,
    NbButtonModule,
    NbIconModule,
    ArchiveResultCard,
    NbInputModule,
    TranslatePipe,
  ],
  templateUrl: './archive-page.html',
  styleUrl: './archive-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ArchivePage {
  protected readonly languages = inject(StoryLanguages);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly api = inject(ArchiveSearchService);
  private readonly catalog = inject(CatalogService);
  private readonly seo = inject(ArchiveSeo);
  private readonly routeParams = toSignal(this.route.paramMap, { requireSync: true });
  private readonly params = toSignal(this.route.queryParamMap, { requireSync: true });
  protected readonly groups = groups;
  protected readonly filterLabels = filterLabels;
  protected readonly materialTypes = Object.keys(filterLabels) as MaterialType[];
  protected readonly filtersOpen = signal(false);
  private readonly filterButton = viewChild('filterButton', {
    read: ElementRef<HTMLButtonElement>,
  });
  protected readonly periodOptions = [
    { label: 'Преди 1945 г.', from: '', to: '1944' },
    { label: '1945–1989 г.', from: '1945', to: '1989' },
    { label: 'След 1989 г.', from: '1990', to: '' },
  ];
  protected readonly groupKinds = Object.keys(groups) as Kind[];
  protected readonly episodes = this.route.snapshot.data['episodes'] === true;
  protected readonly periods = this.route.snapshot.data['periods'] === true;
  protected readonly kind = computed(() =>
    this.groupKinds.find((kind) => kind === this.routeParams().get('kind')),
  );
  protected readonly slug = computed(() => this.routeParams().get('slug') ?? '');
  protected readonly directory = computed(() => Boolean(this.kind()) && !this.slug());
  protected readonly entry = rxResource({
    params: () => {
      const kind = this.kind();
      const slug = this.slug();
      return kind && slug ? { kind, slug } : undefined;
    },
    stream: ({ params }) => this.catalog.getPublicCatalogEntry(params),
  });
  protected readonly entries = rxResource({
    params: () => {
      const kind = this.kind();
      return kind && this.directory()
        ? { kind, after: this.params().get('after') ?? undefined }
        : undefined;
    },
    stream: ({ params }) => this.catalog.listPublicCatalog(params),
  });
  protected readonly places = rxResource({
    params: () =>
      !this.directory() && !this.kind() && !this.episodes ? ('places' as const) : undefined,
    stream: ({ params: kind }) => this.catalog.listPublicCatalog({ kind }),
  });
  protected readonly filters = computed<SearchArchive$Params>(() => {
    const query = this.params();
    const place = query.get('placeId');
    return {
      q: query.get('q') ?? undefined,
      type: this.episodes
        ? 'Episode'
        : this.materialTypes.find((type) => type === query.get('type')),
      placeId: place && uuid.test(place) ? place : undefined,
      language: storyLocale(query.get('language')),
      fromYear: validYear(query.get('fromYear')),
      toYear: validYear(query.get('toYear')),
      cursor: query.get('cursor') ?? undefined,
    };
  });
  protected readonly searchText = linkedSignal(() => this.filters().q ?? '');
  protected readonly filterCount = computed(() => {
    const { type, language, fromYear, toYear, placeId } = this.filters();
    return [type, language, fromYear || toYear, placeId].filter(Boolean).length;
  });
  protected readonly results = rxResource({
    params: () => {
      if (this.directory() || this.unknownKind()) return undefined;
      const filters = this.filters();
      if (!this.slug()) return filters;
      if (!this.entry.hasValue()) return undefined;
      const item = this.entry.value();
      const fields = { topics: 'topicId', categories: 'categoryId', places: 'placeId' } as const;
      return { ...filters, [fields[item.kind]]: item.id };
    },
    stream: ({ params }) => this.api.searchArchive(params),
  });
  protected readonly unknownKind = computed(() => !!this.routeParams().get('kind') && !this.kind());
  private readonly locale = inject(InterfaceLocaleStore);
  protected readonly heading = computed(() => {
    if (this.entry.hasValue()) return this.entry.value().name;
    const label = this.kind();
    return this.locale.text(
      label
        ? groups[label]
        : this.episodes
          ? 'Епизоди'
          : this.periods
            ? 'Исторически периоди'
            : 'Архив',
    );
  });
  protected readonly description = computed(() => {
    if (!this.entry.hasValue()) {
      if (this.kind() || this.periods) return '';
      return this.locale.text(
        this.episodes
          ? 'Кратки документални истории с архивни материали и източници.'
          : 'Търси по ключова дума, място, период или вид материал.',
      );
    }
    const fields = this.entry.value().fields;
    const value: unknown = fields['summary'] ?? fields['description'];
    return typeof value === 'string' ? value : '';
  });
  protected readonly unavailable = computed(() => {
    const error = this.entry.error();
    return this.unknownKind() || (error instanceof HttpErrorResponse && error.status === 404);
  });
  protected readonly error = computed(() =>
    Boolean(this.entry.error() || this.entries.error() || this.results.error()),
  );
  protected readonly loading = computed(
    () => this.entry.isLoading() || this.entries.isLoading() || this.results.isLoading(),
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => this.seo.clear());
    effect(() => {
      const canonical = this.entry.hasValue()
        ? '/archive/' + this.entry.value().kind + '/' + encodeURIComponent(this.entry.value().slug)
        : this.router.url.split(/[?#]/)[0];
      const { q, type, language, fromYear, toYear, cursor, placeId } = this.filters();
      this.seo.set(
        this.heading(),
        this.description().slice(0, 160) ||
          this.locale.text('Снимки, документи и лични истории от българския архив.'),
        canonical,
        !(
          this.error() ||
          this.unavailable() ||
          q ||
          (type && !this.episodes) ||
          placeId ||
          language ||
          fromYear ||
          toYear ||
          cursor ||
          (this.slug() && !this.entry.hasValue())
        ),
      );
    });
  }

  protected submit(event: SubmitEvent, form: HTMLFormElement): void {
    event.preventDefault();
    this.filtersOpen.set(false);
    const data = new FormData(form);
    const value = (name: string) => String(data.get(name) ?? '').trim() || null;
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        q: this.searchText().trim() || null,
        type: value('type'),
        placeId: value('placeId'),
        language: value('language'),
        fromYear: value('fromYear'),
        toYear: value('toYear'),
      },
    });
  }

  protected closeFilters(): void {
    if (!this.filtersOpen()) return;
    this.filtersOpen.set(false);
    this.filterButton()?.nativeElement.focus();
  }

  protected retry(): void {
    if (this.entry.error()) this.entry.reload();
    else if (this.directory()) this.entries.reload();
    else this.results.reload();
  }
}
