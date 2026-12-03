import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { rxResource, takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { NbAuthService, NbTokenService } from '@nebular/auth';
import { NbAlertModule, NbButtonModule, NbCardModule, NbInputModule } from '@nebular/theme';
import { firstValueFrom } from 'rxjs';
import type { AccountDeletionReceipt } from '../../api/generated/models/account-deletion-receipt';
import { AuthService } from '../../api/generated/services/auth.service';
import { problemCode } from '../../core/auth/auth-errors';
import { SiteNumberPipe } from '../../core/localization/site-formats.pipe';
import { TranslatePipe } from '../../core/localization/translate.pipe';

@Component({
  imports: [
    FormsModule,
    RouterLink,
    NbAlertModule,
    NbButtonModule,
    NbCardModule,
    NbInputModule,
    SiteNumberPipe,
    TranslatePipe,
  ],
  templateUrl: './account-privacy.html',
  styleUrl: './account.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AccountPrivacy {
  private readonly auth = inject(AuthService);
  private readonly tokens = inject(NbTokenService);
  private readonly destroy = inject(DestroyRef);
  protected readonly signedIn = toSignal(inject(NbAuthService).isAuthenticated());
  protected readonly profile = rxResource({ stream: () => this.auth.getProfile() });
  protected readonly preview = rxResource({ stream: () => this.auth.getAccountDeletionPreview() });
  protected readonly confirming = signal(false);
  protected readonly deleting = signal(false);
  protected readonly password = signal('');
  protected readonly code = signal('');
  protected readonly error = signal('');
  protected readonly receipt = signal<AccountDeletionReceipt | null>(null);

  protected resetConfirmation(): void {
    this.confirming.set(false);
    this.password.set('');
    this.code.set('');
    this.error.set('');
  }

  protected async remove(): Promise<void> {
    const password = this.password();
    if (this.deleting() || !this.confirming() || !this.profile.hasValue() || !password) return;
    this.deleting.set(true);
    this.error.set('');
    try {
      if (this.profile.value().mfaEnabled) {
        await firstValueFrom(
          this.auth
            .verifyMfa({ body: { code: this.code() } })
            .pipe(takeUntilDestroyed(this.destroy)),
        );
      }
      const result = await firstValueFrom(
        this.auth.deleteOwnAccount({ body: { password } }).pipe(takeUntilDestroyed(this.destroy)),
      );
      this.resetConfirmation();
      this.receipt.set(result);
      await firstValueFrom(this.tokens.clear());
    } catch (error: unknown) {
      this.error.set(
        problemCode(error) === 'last_active_admin'
          ? 'Този профил е единственият активен администратор.'
          : ['account_deletion_password_invalid', 'invalid_mfa_challenge', 'mfa_required'].includes(
                problemCode(error) ?? '',
              )
            ? 'Проверката на самоличността не успя. Опитай отново.'
            : 'Изтриването временно не е достъпно. Опитай отново.',
      );
    } finally {
      this.password.set('');
      this.code.set('');
      this.deleting.set(false);
    }
  }
}
