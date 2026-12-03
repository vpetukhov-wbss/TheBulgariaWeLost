import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NbAlertModule, NbButtonModule, NbCardModule } from '@nebular/theme';
import { catchError, throwError } from 'rxjs';
import { TRANSLATION_REVIEW_STATUS } from '../../api/generated/models/translation-review-status-array';
import { TranslationsService } from '../../api/generated/services/translations.service';
import { InterfaceLocaleStore } from '../../core/localization/interface-locale.store';
import { TranslatePipe } from '../../core/localization/translate.pipe';
import { EditorialAccess } from '../editorial/editorial-access';
import { StoryLanguages, storyLocale, translationStatuses } from './story-languages';
import { TranslationSelect } from './translation-select';

@Component({
  imports: [
    RouterLink,
    NbAlertModule,
    NbButtonModule,
    NbCardModule,
    TranslatePipe,
    TranslationSelect,
  ],
  templateUrl: './translation-queue.html',
  styleUrl: './translation-workspace.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TranslationQueue {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly api = inject(TranslationsService);
  private readonly access = inject(EditorialAccess);
  private readonly messages = inject(InterfaceLocaleStore);
  private readonly query = toSignal(this.route.queryParamMap, { requireSync: true });
  protected readonly languages = inject(StoryLanguages);
  protected readonly statuses = translationStatuses;
  protected readonly withdrawn =
    this.router.currentNavigation()?.extras.state?.['translationWithdrawn'] === true;
  protected readonly languageOptions = computed(() => [
    { value: '', label: this.messages.text('Всички езици') },
    ...this.languages.catalog().map(({ code, nativeName }) => ({
      value: code,
      label: nativeName,
      lang: code,
    })),
  ]);
  protected readonly statusOptions = computed(() =>
    TRANSLATION_REVIEW_STATUS.map((value) => ({
      value,
      label: this.messages.text(this.statuses[value]),
    })),
  );
  protected readonly filters = computed(() => {
    const query = this.query();
    const status =
      TRANSLATION_REVIEW_STATUS.find((key) => key === query.get('status')) ?? 'Submitted';
    const page = Number(query.get('page'));
    return {
      status,
      locale: storyLocale(query.get('locale')),
      page: Number.isInteger(page) && page >= 1 && page <= 1_000_000 ? page : 1,
    };
  });
  protected readonly results = rxResource({
    params: () => this.filters(),
    stream: ({ params }) =>
      this.api.listEditorialTranslationReviews(params).pipe(
        catchError((error: unknown) => {
          void this.access.redirectOnAccessError(error);
          return throwError(() => error);
        }),
      ),
  });

  protected apply(status: string, locale: string): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { status, locale: locale || null },
    });
  }
}
