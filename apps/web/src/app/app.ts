import { TranslatePipe } from './core/localization/translate.pipe';
import { Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { NbSecurityModule } from '@nebular/security';
import { NbButtonModule, NbLayoutModule } from '@nebular/theme';
import { SessionSignOut } from './core/auth/session-sign-out';
import { SiteLocalePicker } from './core/localization/site-locale-picker';
import { SiteFooter, SiteNotices } from './core/site-presentation/site-presentation';
import { SitePresentationResource } from './core/site-presentation/site-presentation.resource';

@Component({
  selector: 'app-root',
  imports: [
    RouterLink,
    RouterLinkActive,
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
  private readonly router = inject(Router);
  private readonly site = inject(SitePresentationResource);

  protected readonly signOut = inject(SessionSignOut);
  protected readonly presentation = this.site.settings;
  protected readonly siteName = this.site.displayName;
  private readonly routeSection = computed(
    () =>
      this.router.lastSuccessfulNavigation()?.finalUrl?.root.children['primary']?.segments[0]?.path,
  );
  protected readonly inPortal = computed(() => this.routeSection() === undefined);
  protected readonly inBackOffice = computed(() => this.routeSection() === 'admin');
  protected readonly inArchive = computed(() =>
    ['archive', 'materials'].includes(this.routeSection() ?? ''),
  );
  protected readonly menuOpen = signal(false);
  protected readonly hasFooter = computed(() => {
    const site = this.presentation();
    return !!(site.footerLinks.length || site.socialLinks.length || site.supportContact);
  });

  protected skipToContent(event: MouseEvent, content: HTMLElement): void {
    event.preventDefault();
    content.focus();
  }

  private readonly menuButton = viewChild('menuButton', { read: ElementRef<HTMLButtonElement> });

  protected closeMenu(): void {
    if (!this.menuOpen()) return;
    this.menuOpen.set(false);
    this.menuButton()?.nativeElement.focus();
  }
}
