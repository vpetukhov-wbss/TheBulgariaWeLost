import { TranslatePipe } from './core/localization/translate.pipe';
import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { NbAuthService, NbTokenService } from '@nebular/auth';
import { NbSecurityModule } from '@nebular/security';
import { NbButtonModule, NbLayoutModule, NbToastrService } from '@nebular/theme';
import { firstValueFrom } from 'rxjs';
import { AUTH_STRATEGY } from './core/auth/auth.config';
import { InterfaceLocaleStore } from './core/localization/interface-locale.store';
import { SiteLocalePicker } from './core/localization/site-locale-picker';
import { SiteFooter, SiteNotices } from './core/site-presentation/site-presentation';
import { SitePresentationResource } from './core/site-presentation/site-presentation.resource';

@Component({
  selector: 'app-root',
  imports: [
    RouterLink,
    RouterOutlet,
    NbLayoutModule,
    NbButtonModule,
    NbSecurityModule,
    SiteFooter,
    SiteNotices,
    TranslatePipe,
    SiteLocalePicker,
  ],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  private readonly auth = inject(NbAuthService);
  private readonly tokens = inject(NbTokenService);
  private readonly router = inject(Router);
  private readonly toastr = inject(NbToastrService);
  private readonly locale = inject(InterfaceLocaleStore);
  private readonly site = inject(SitePresentationResource);

  protected readonly presentation = this.site.settings;
  protected readonly siteName = this.site.displayName;
  protected readonly inBackOffice = computed(
    () =>
      this.router.lastSuccessfulNavigation()?.finalUrl?.root.children['primary']?.segments[0]
        ?.path === 'admin',
  );
  protected readonly hasFooter = computed(() => {
    const site = this.presentation();
    return !!(site.footerLinks.length || site.socialLinks.length || site.supportContact);
  });
  protected readonly signingOut = signal(false);

  protected skipToContent(event: MouseEvent, content: HTMLElement): void {
    event.preventDefault();
    content.focus();
  }

  protected async logout(): Promise<void> {
    if (this.signingOut()) return;
    this.signingOut.set(true);
    try {
      const result = await firstValueFrom(this.auth.logout(AUTH_STRATEGY));
      if (!result.isSuccess()) {
        this.toastr.warning(
          this.locale.text('Локалната сесия е прекратена. Сървърът не потвърди изхода.'),
        );
      }
    } finally {
      await firstValueFrom(this.tokens.clear());
      this.signingOut.set(false);
      await this.router.navigate(['/login']);
    }
  }
}
