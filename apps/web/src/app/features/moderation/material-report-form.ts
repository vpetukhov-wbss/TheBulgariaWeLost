import { TranslatePipe } from '../../core/localization/translate.pipe';
import { KeyValuePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { NbAlertModule, NbButtonModule, NbInputModule } from '@nebular/theme';
import { firstValueFrom } from 'rxjs';
import type { CreateModerationReportRequest } from '../../api/generated/models/create-moderation-report-request';
import type { ReportReason } from '../../api/generated/models/report-reason';
import type { StoryLocaleCode } from '../../api/generated/models/story-locale-code';
import { ModerationService } from '../../api/generated/services/moderation.service';
import { actionError } from '../../core/auth/auth-errors';
import { reportReasons } from './moderation-labels';
import { StoryLanguages } from '../translations/story-languages';

@Component({
  selector: 'app-material-report-form',
  imports: [
    KeyValuePipe,
    ReactiveFormsModule,
    NbAlertModule,
    NbButtonModule,
    NbInputModule,
    TranslatePipe,
  ],
  templateUrl: './material-report-form.html',
  styleUrl: '../editorial/editorial.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MaterialReportForm {
  private readonly api = inject(ModerationService);
  private readonly builder = inject(FormBuilder).nonNullable;
  readonly slug = input.required<string>();
  readonly translationLocale = input<StoryLocaleCode>();
  private readonly target = computed(() => ({
    slug: this.slug(),
    translationLocale: this.translationLocale(),
  }));
  protected readonly languages = inject(StoryLanguages);
  protected readonly open = signal(false);
  protected readonly busy = signal(false);
  protected readonly sent = signal(false);
  protected readonly error = signal('');
  protected readonly reasons = reportReasons;
  private pending?: { signature: string; key: string };

  protected readonly form = this.builder.group({
    reasonCode: this.builder.control<ReportReason | ''>('', Validators.required),
    description: ['', Validators.maxLength(1500)],
    evidenceUrl: ['', [Validators.maxLength(1500), Validators.pattern(/^https?:\/\/\S+$/i)]],
  });

  constructor() {
    effect(() => {
      this.target();
      this.form.reset();
      this.open.set(false);
      this.busy.set(false);
      this.sent.set(false);
      this.error.set('');
      this.pending = undefined;
    });
  }

  protected async send(): Promise<void> {
    if (this.busy() || this.sent()) return;
    const value = this.form.getRawValue();
    if (this.form.invalid || !value.reasonCode) {
      this.error.set('Избери причина. За източник използвай пълен HTTP или HTTPS адрес.');
      return;
    }
    const target = this.target();
    const { slug, translationLocale } = target;
    const description = value.description.trim();
    const evidenceUrl = value.evidenceUrl.trim();
    const body: CreateModerationReportRequest = {
      reasonCode: value.reasonCode,
      ...(translationLocale ? { translationLocale } : {}),
      ...(description ? { description } : {}),
      ...(evidenceUrl ? { evidenceUrl } : {}),
    };
    const signature = JSON.stringify([slug, body]);
    if (this.pending?.signature !== signature)
      this.pending = { signature, key: crypto.randomUUID() };
    this.error.set('');
    this.busy.set(true);
    try {
      await firstValueFrom(
        this.api.submitModerationReport({ slug, 'Idempotency-Key': this.pending.key, body }),
      );
      if (this.target() !== target) return;
      this.sent.set(true);
      this.open.set(false);
      this.form.reset();
      this.pending = undefined;
    } catch (error: unknown) {
      if (this.target() !== target) return;
      this.error.set(
        error instanceof HttpErrorResponse && error.status === 429
          ? 'Изчакай малко, преди да опиташ отново.'
          : actionError(error, 'Сигналът не можа да се подаде. Провери данните и опитай отново.'),
      );
    } finally {
      if (this.target() === target) this.busy.set(false);
    }
  }
}
