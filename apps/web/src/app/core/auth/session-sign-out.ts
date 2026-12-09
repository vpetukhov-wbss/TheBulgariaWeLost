import { Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { NbAuthService, NbTokenService } from '@nebular/auth';
import { NbToastrService } from '@nebular/theme';
import { firstValueFrom } from 'rxjs';
import { InterfaceLocaleStore } from '../localization/interface-locale.store';
import { AUTH_STRATEGY } from './auth.config';

@Injectable({ providedIn: 'root' })
export class SessionSignOut {
  private readonly auth = inject(NbAuthService);
  private readonly tokens = inject(NbTokenService);
  private readonly router = inject(Router);
  private readonly toastr = inject(NbToastrService);
  private readonly locale = inject(InterfaceLocaleStore);
  private readonly pending = signal(false);
  readonly busy = this.pending.asReadonly();

  async run(): Promise<void> {
    if (this.busy()) return;
    this.pending.set(true);
    try {
      const result = await firstValueFrom(this.auth.logout(AUTH_STRATEGY));
      if (!result.isSuccess()) {
        this.toastr.warning(
          this.locale.text('Локалната сесия е прекратена. Сървърът не потвърди изхода.'),
        );
      }
    } finally {
      await firstValueFrom(this.tokens.clear());
      this.pending.set(false);
      await this.router.navigate(['/login']);
    }
  }
}
