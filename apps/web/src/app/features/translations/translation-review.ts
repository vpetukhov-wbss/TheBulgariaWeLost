import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { rxResource, takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NbAlertModule, NbButtonModule, NbCardModule, NbInputModule } from '@nebular/theme';
import { catchError, firstValueFrom, throwError, type Observable } from 'rxjs';
import { TranslationsService } from '../../api/generated/services/translations.service';
import { actionError } from '../../core/auth/auth-errors';
import { TranslatePipe } from '../../core/localization/translate.pipe';
import { EditorialAccess } from '../editorial/editorial-access';
import { StoryLanguages, translationStatuses } from './story-languages';
import { TranslationText } from './translation-text';

type ReasonedDecision = 'correct' | 'withdraw';

@Component({
  imports: [
    RouterLink,
    NbAlertModule,
    NbButtonModule,
    NbCardModule,
    NbInputModule,
    TranslatePipe,
    TranslationText,
  ],
  templateUrl: './translation-review.html',
  styleUrl: './translation-workspace.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TranslationReview {
  private readonly api = inject(TranslationsService);
  private readonly access = inject(EditorialAccess);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly destroy = inject(DestroyRef);
  private readonly params = toSignal(this.route.paramMap, { requireSync: true });
  private readonly id = computed(() => this.params().get('id') ?? '');
  private readonly query = toSignal(this.route.queryParamMap, { requireSync: true });
  protected readonly languages = inject(StoryLanguages);
  protected readonly statuses = translationStatuses;
  protected readonly publishedView = computed(() => this.query().get('view') === 'published');
  protected readonly filters = computed(() => {
    const query = this.query();
    return { status: query.get('status'), locale: query.get('locale'), page: query.get('page') };
  });
  protected readonly comparison = rxResource({
    params: () => ({
      id: this.id(),
      view: this.publishedView() ? ('published' as const) : ('current' as const),
    }),
    stream: ({ params }) =>
      this.api.compareEditorialTranslation$Response(params).pipe(
        catchError((error: unknown) => {
          void this.access.redirectOnAccessError(error);
          return throwError(() => error);
        }),
      ),
  });
  protected readonly detail = computed(() =>
    this.comparison.hasValue() ? this.comparison.value().body : undefined,
  );
  protected readonly showCurrent = signal(false);
  protected readonly source = computed(() => {
    const detail = this.detail();
    return (this.showCurrent() ? detail?.currentSource : undefined) ?? detail?.source;
  });
  protected readonly pending = signal<ReasonedDecision | null>(null);
  protected readonly reason = signal('');
  protected readonly busy = signal(false);
  protected readonly success = signal('');
  protected readonly error = signal('');
  protected readonly conflict = signal(false);

  protected readonly canPublish = computed(() => {
    const proposal = this.detail()?.proposal;
    const displayed = this.source()?.revisionNumber;
    return (
      proposal?.status === 'Submitted' &&
      displayed !== undefined &&
      displayed === proposal.currentOriginalRevisionNumber &&
      displayed >= proposal.sourceRevisionNumber
    );
  });

  constructor() {
    effect(() => {
      this.id();
      this.showCurrent.set(false);
      this.conflict.set(false);
      this.chooseDecision(null);
    });
  }

  protected reload(): void {
    this.conflict.set(false);
    this.error.set('');
    this.showCurrent.set(false);
    this.comparison.reload();
  }

  protected chooseDecision(decision: ReasonedDecision | null): void {
    this.pending.set(decision);
    this.reason.set('');
    this.error.set('');
    this.success.set('');
  }

  protected async decide(decision: ReasonedDecision | 'publish'): Promise<void> {
    const proposal = this.detail()?.proposal;
    const source = this.source();
    const etag = this.comparison.hasValue() ? this.comparison.value().headers.get('ETag') : null;
    const reason = this.reason().trim();
    if (
      !proposal ||
      !source ||
      !etag ||
      this.busy() ||
      this.conflict() ||
      this.comparison.isLoading()
    )
      return;
    if (decision === 'publish' && !this.canPublish()) return;
    if (decision !== 'publish' && reason.length < 3) return;
    if (decision === 'correct' && proposal.status !== 'Submitted') return;
    if (decision === 'withdraw' && !this.publishedView()) return;

    this.busy.set(true);
    this.error.set('');
    this.success.set('');
    try {
      if (decision === 'publish') {
        await this.send(
          this.api.publishTranslationProposal({
            id: proposal.id,
            'If-Match': etag,
            body: {
              expectedPublicationVersion: proposal.publicationVersion,
              reviewedOriginalRevisionNumber: source.revisionNumber,
            },
          }),
        );
        if (this.id() !== proposal.id) return;
        this.success.set('Езиковата версия е публикувана.');
        await this.router.navigate([], {
          relativeTo: this.route,
          queryParamsHandling: 'merge',
          queryParams: { view: 'published' },
          replaceUrl: true,
        });
      } else if (decision === 'correct') {
        await this.send(
          this.api.requestTranslationChanges({
            id: proposal.id,
            'If-Match': etag,
            body: { reason },
          }),
        );
        if (this.id() !== proposal.id) return;
        this.chooseDecision(null);
        this.success.set('Преводът е върнат за корекция.');
        this.comparison.reload();
      } else {
        await this.send(
          this.api.withdrawPublishedTranslation({
            id: proposal.id,
            body: { reason, expectedPublicationVersion: proposal.publicationVersion },
          }),
        );
        if (this.id() !== proposal.id) return;
        await this.router.navigate(['/admin/translations'], {
          queryParams: this.filters(),
          state: { translationWithdrawn: true },
        });
      }
    } catch (error: unknown) {
      if (this.destroy.destroyed || this.id() !== proposal.id) return;
      if (await this.access.redirectOnAccessError(error)) return;
      const conflict = error instanceof HttpErrorResponse && [404, 409, 412].includes(error.status);
      this.conflict.set(conflict);
      this.error.set(
        conflict
          ? 'Оригиналът или преводът е променен. Зареди отново, за да прегледаш актуалните версии.'
          : actionError(error, 'Решението за превода не можа да се запази.'),
      );
    } finally {
      this.busy.set(false);
    }
  }

  private send<T>(request: Observable<T>): Promise<T> {
    return firstValueFrom(request.pipe(takeUntilDestroyed(this.destroy)));
  }
}
