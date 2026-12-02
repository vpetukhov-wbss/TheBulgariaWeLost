import { SiteDatePipe, SiteNumberPipe } from '../../core/localization/site-formats.pipe';
import { TranslatePipe } from '../../core/localization/translate.pipe';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NbAlertModule, NbButtonModule, NbCardModule, NbInputModule } from '@nebular/theme';
import { catchError, firstValueFrom, forkJoin, of, switchMap } from 'rxjs';
import type { AdDailyMetric } from '../../api/generated/models/ad-daily-metric';
import type { Advertiser } from '../../api/generated/models/advertiser';
import type { AdvertiserInput } from '../../api/generated/models/advertiser-input';
import type { Campaign } from '../../api/generated/models/campaign';
import type { CampaignInput } from '../../api/generated/models/campaign-input';
import type { CampaignTransition } from '../../api/generated/models/campaign-transition';
import type { Creative } from '../../api/generated/models/creative';
import type { Placement } from '../../api/generated/models/placement';
import { AdminAdvertisingService } from '../../api/generated/services/admin-advertising.service';
import { AdminMediaService } from '../../api/generated/services/admin-media.service';
import { MediaService } from '../../api/generated/services/media.service';
import { ArchiveSearchService } from '../../api/generated/services/archive-search.service';
import { actionError, problemCode } from '../../core/auth/auth-errors';
import { CatalogPicker } from '../author/catalog-picker';
import { EditorialAccess } from '../editorial/editorial-access';

const utcInput = (date: Date) => date.toISOString().slice(0, 16);
const utcDay = (date: Date) => date.toISOString().slice(0, 10);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
const placements = { Home: 'Начало', Topic: 'Тема', Category: 'Категория', Episode: 'Епизод' };
const stages = {
  Draft: 'Чернова',
  InReview: 'За преглед',
  Approved: 'Одобрена',
  Stopped: 'Спряна',
};
const actions = { SubmitForReview: 'Изпрати за преглед', Approve: 'Одобри', Stop: 'Спри' };
const problems: Record<string, string> = {
  campaign_invalid_destination: 'Въведи валиден HTTPS адрес.',
  campaign_invalid_period: 'Краят трябва да е след началото.',
  campaign_report_range: 'Избери период до 366 дни, с крайна дата след началната.',
  campaign_invalid_context: 'Избери конкретна страница за тази позиция.',
  campaign_review_requirements:
    'Провери периода, рекламодателя, страницата и готовото изображение с уредени права.',
  version_conflict: 'Записът е променен. Копирай нужните редакции и презареди страницата.',
};

@Component({
  imports: [
    FormsModule,
    RouterLink,
    NbAlertModule,
    NbButtonModule,
    NbCardModule,
    NbInputModule,
    CatalogPicker,
    TranslatePipe,
    SiteNumberPipe,
    SiteDatePipe,
  ],
  templateUrl: './admin-advertising.html',
  styleUrl: './admin-advertising.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminAdvertising {
  private readonly api = inject(AdminAdvertisingService);
  private readonly mediaLibrary = inject(AdminMediaService);
  private readonly media = inject(MediaService);
  private readonly archive = inject(ArchiveSearchService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute).snapshot;
  private readonly access = inject(EditorialAccess);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly id = this.route.paramMap.get('id');
  protected readonly editor = this.route.data['editor'] as 'advertiser' | 'campaign' | undefined;
  protected readonly editing = this.id !== null;
  protected readonly advertisers = signal<Advertiser[]>([]);
  protected readonly campaigns = signal<Campaign[]>([]);
  protected readonly episodes = signal<{ id: string; title: string }[]>([]);
  protected readonly pending = signal(false);
  protected readonly loaded = signal(false);
  protected readonly message = signal('');
  protected readonly error = signal('');
  protected readonly previewUrl = signal('');
  protected readonly previewBusy = signal(false);
  protected readonly advertiserVersion = signal(0);
  protected readonly selectedCampaign = signal<Campaign | undefined>(undefined);
  protected readonly advertiser = signal<AdvertiserInput>({ name: '', contact: '', active: true });
  protected readonly campaign = signal<CampaignInput>({
    name: '',
    advertiserId: '',
    placement: 'Home',
    startsAtUtc: utcInput(new Date()),
    endsAtUtc: utcInput(new Date(Date.now() + 7 * 86_400_000)),
  });
  protected readonly creative = signal<Creative>({
    mediaAssetId: '',
    text: '',
    destinationUrl: '',
  });
  protected readonly metrics = signal<AdDailyMetric[] | undefined>(undefined);
  protected readonly from = signal(utcDay(daysAgo(29)));
  protected readonly to = signal(utcDay(new Date()));
  protected readonly positions = placements;
  protected readonly placementKeys = Object.keys(placements) as Placement[];
  protected readonly stages = stages;
  protected readonly actionLabels = actions;

  constructor() {
    effect((cleanup) => {
      const url = this.previewUrl();
      if (url) cleanup(() => URL.revokeObjectURL(url));
    });
    void this.load();
  }

  protected async load(): Promise<void> {
    await this.run(async () => {
      if (!this.editor) {
        const result = await firstValueFrom(
          forkJoin({
            advertisers: this.api.listAdvertisers(),
            campaigns: this.api.listCampaigns(),
          }),
        );
        this.advertisers.set(result.advertisers);
        this.campaigns.set(result.campaigns);
      } else if (this.editor === 'advertiser' && this.id && this.editing) {
        this.loadAdvertiser(await firstValueFrom(this.api.getAdvertiser({ id: this.id })));
      } else if (this.editor === 'campaign') {
        const support = await firstValueFrom(
          forkJoin({
            advertisers: this.api.listAdvertisers(),
            episodes: this.archive
              .searchArchive({ type: 'Episode' })
              .pipe(catchError(() => of({ items: [] }))),
          }),
        );
        this.advertisers.set(support.advertisers);
        this.episodes.set(support.episodes.items);
        if (this.id && this.editing)
          this.loadCampaign(await firstValueFrom(this.api.getCampaign({ id: this.id })));
      }
      this.loaded.set(true);
    });
  }

  protected hasEpisode(id: string): boolean {
    return this.episodes().some((episode) => episode.id === id);
  }

  protected patchAdvertiser(patch: Partial<AdvertiserInput>): void {
    this.advertiser.update((value) => ({ ...value, ...patch }));
  }

  protected patchCampaign(patch: Partial<CampaignInput>): void {
    this.campaign.update((value) => ({ ...value, ...patch }));
  }

  protected patchCreative(patch: Partial<Creative>): void {
    this.creative.update((value) => ({ ...value, ...patch }));
    if (patch.mediaAssetId !== undefined) this.previewUrl.set('');
  }

  protected availableActions(status: Campaign['reviewStatus']): CampaignTransition['action'][] {
    return {
      Draft: ['SubmitForReview', 'Stop'],
      InReview: ['Approve', 'Stop'],
      Approved: ['Stop'],
      Stopped: [],
    }[status] as CampaignTransition['action'][];
  }

  protected async saveAdvertiser(): Promise<void> {
    await this.run(async () => {
      const body = this.advertiser();
      const saved =
        this.editing && this.id
          ? await firstValueFrom(
              this.api.updateAdvertiser({
                id: this.id,
                body: { ...body, expectedVersion: this.advertiserVersion() },
              }),
            )
          : await firstValueFrom(this.api.createAdvertiser({ body }));
      this.loadAdvertiser(saved);
      if (!this.editing) await this.router.navigate(['/admin/advertising/advertisers', saved.id]);
      this.message.set('Рекламодателят е записан.');
    });
  }

  protected async saveCampaign(): Promise<void> {
    await this.run(async () => {
      const draft = this.campaign();
      const creative = this.creative();
      const body: CampaignInput = {
        ...draft,
        startsAtUtc: new Date(draft.startsAtUtc + 'Z').toISOString(),
        endsAtUtc: new Date(draft.endsAtUtc + 'Z').toISOString(),
        ...(Object.values(creative).some(Boolean) ? { creative } : {}),
      };
      const previous = this.selectedCampaign();
      const saved = previous
        ? await firstValueFrom(
            this.api.updateCampaign({
              id: previous.id,
              body: { ...body, expectedVersion: previous.version },
            }),
          )
        : await firstValueFrom(this.api.createCampaign({ body }));
      this.loadCampaign(saved);
      if (!previous) await this.router.navigate(['/admin/advertising/campaigns', saved.id]);
      this.message.set('Кампанията е записана.');
    });
  }

  protected async transition(action: CampaignTransition['action']): Promise<void> {
    const current = this.selectedCampaign();
    if (!current) return;
    await this.run(async () => {
      const saved = await firstValueFrom(
        this.api.transitionCampaign({
          id: current.id,
          body: { action, expectedVersion: current.version },
        }),
      );
      this.loadCampaign(saved);
      this.message.set('Статусът на кампанията е обновен.');
    });
  }

  protected campaignDirty(): boolean {
    const saved = this.selectedCampaign();
    if (!saved) return true;
    const { advertiserId, name, placement, contextId, startsAtUtc, endsAtUtc } = this.campaign();
    const { mediaAssetId, text, destinationUrl } = this.creative();
    return (
      name !== saved.name ||
      advertiserId !== saved.advertiserId ||
      placement !== saved.placement ||
      (contextId || undefined) !== saved.contextId ||
      startsAtUtc !== saved.startsAtUtc.slice(0, 16) ||
      endsAtUtc !== saved.endsAtUtc.slice(0, 16) ||
      mediaAssetId !== (saved.creative?.mediaAssetId ?? '') ||
      text !== (saved.creative?.text ?? '') ||
      destinationUrl !== (saved.creative?.destinationUrl ?? '')
    );
  }

  protected async preview(): Promise<void> {
    if (this.previewBusy()) return;
    this.previewBusy.set(true);
    this.error.set('');
    const id = this.creative().mediaAssetId;
    this.mediaLibrary
      .createAdminMediaPreviewGrant({ id })
      .pipe(
        switchMap(({ assetId, grant }) =>
          this.media.readMedia({ assetId, variant: 'preview', grant }),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (blob) => {
          this.previewBusy.set(false);
          if (this.creative().mediaAssetId === id) this.previewUrl.set(URL.createObjectURL(blob));
        },
        error: (error: unknown) => {
          this.previewBusy.set(false);
          void this.fail(error, 'Изображението не може да се зареди.');
        },
      });
  }

  protected async report(): Promise<void> {
    const id = this.selectedCampaign()?.id;
    if (!id) return;
    await this.run(async () => {
      this.metrics.set(
        await firstValueFrom(
          this.api.listCampaignMetrics({ id, from: this.from(), to: this.to() }),
        ),
      );
    });
  }

  private loadAdvertiser({ id: _id, version, ...input }: Advertiser): void {
    this.advertiserVersion.set(version);
    this.advertiser.set(input);
  }

  private loadCampaign(campaign: Campaign): void {
    this.selectedCampaign.set(campaign);
    const { id: _id, reviewStatus: _status, version: _version, creative, ...input } = campaign;
    this.campaign.set({
      ...input,
      startsAtUtc: input.startsAtUtc.slice(0, 16),
      endsAtUtc: input.endsAtUtc.slice(0, 16),
    });
    this.creative.set(creative ?? { mediaAssetId: '', text: '', destinationUrl: '' });
    this.previewUrl.set('');
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.pending()) return;
    this.pending.set(true);
    this.error.set('');
    this.message.set('');
    try {
      await action();
    } catch (error: unknown) {
      await this.fail(error, 'Операцията не можа да се изпълни.');
    } finally {
      this.pending.set(false);
    }
  }

  private async fail(error: unknown, fallback: string): Promise<void> {
    if (await this.access.redirectOnAccessError(error)) return;
    this.error.set(problems[problemCode(error) ?? ''] ?? actionError(error, fallback));
  }
}
