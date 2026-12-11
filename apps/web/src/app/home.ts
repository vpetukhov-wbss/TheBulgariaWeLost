import { Component, DestroyRef, effect, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { NbButtonModule, NbIconModule, NbInputModule } from '@nebular/theme';
import { InterfaceLocaleStore } from './core/localization/interface-locale.store';
import { TranslatePipe } from './core/localization/translate.pipe';
import { SitePresentationResource } from './core/site-presentation/site-presentation.resource';
import { AdSlot } from './features/advertising/ad-slot';
import { ArchiveResultCard } from './features/archive/archive-result-card';
import { ArchiveSeo } from './features/archive/archive-seo';

@Component({
  imports: [
    AdSlot,
    ArchiveResultCard,
    RouterLink,
    NbButtonModule,
    NbIconModule,
    NbInputModule,
    TranslatePipe,
  ],
  templateUrl: './home.html',
  styleUrl: './home.scss',
})
export class Home {
  private readonly site = inject(SitePresentationResource);
  private readonly router = inject(Router);
  protected readonly presentation = this.site.settings;
  protected readonly siteName = this.site.displayName;

  constructor() {
    const seo = inject(ArchiveSeo);
    const locale = inject(InterfaceLocaleStore);
    inject(DestroyRef).onDestroy(() => seo.clear());
    effect(() =>
      seo.set(
        locale.text('Начало'),
        locale.text('Дигитален архив на снимки, документи и лични истории от България.'),
        '/bulgaria',
      ),
    );
  }

  protected search(event: SubmitEvent, value: string): void {
    event.preventDefault();
    void this.router.navigate(['/archive'], { queryParams: { q: value.trim() || null } });
  }
}
