import { openPreferredStoryLanguage } from './features/translations/story-languages';
import { TranslatePipe } from './core/localization/translate.pipe';
import { InterfaceLocaleStore } from './core/localization/interface-locale.store';
import { AdSlot } from './features/advertising/ad-slot';
import { Component, DestroyRef, effect, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NbSecurityModule } from '@nebular/security';
import { NbButtonModule, NbCardModule } from '@nebular/theme';
import { ArchiveSeo } from './features/archive/archive-seo';
import { SitePresentationResource } from './core/site-presentation/site-presentation.resource';

@Component({
  imports: [AdSlot, RouterLink, NbButtonModule, NbCardModule, NbSecurityModule, TranslatePipe],
  template: `
    <nb-card>
      <nb-card-body>
        <h1>{{ siteName() }}</h1>
        <p>{{ 'Дигитален архив на снимки, документи и лични истории.' | t }}</p>
        <p>
          <a nbButton status="primary" routerLink="/archive">{{ 'Разгледай архива' | t }}</a>
        </p>
        <a *nbIsGranted="['sign-in', 'session']" nbButton status="primary" routerLink="/register">
          {{ 'Създай профил' | t }}
        </a>
        <a *nbIsGranted="['view', 'account']" nbButton status="primary" routerLink="/account">
          {{ 'Моят профил' | t }}
        </a>
      </nb-card-body>
    </nb-card>
    <app-ad-slot placement="Home" />
    @if (presentation().featuredMaterials.length) {
      <nb-card>
        <nb-card-header
          ><h2>{{ 'Избрано от архива' | t }}</h2></nb-card-header
        >
        <nb-card-body>
          <ul>
            @for (material of presentation().featuredMaterials; track material.id) {
              <li>
                <a [routerLink]="['/materials', material.slug]" [info]="preferredStoryLanguage">{{
                  material.title
                }}</a>
                @if (material.authorAnonymized) {
                  <span> · {{ 'Без автор' | t }}</span>
                }
              </li>
            }
          </ul>
        </nb-card-body>
      </nb-card>
    }
  `,
  styles: ['h1, h2 { margin: 0; } h2 { font-size: 1.15rem; }'],
})
export class Home {
  protected readonly preferredStoryLanguage = openPreferredStoryLanguage;
  private readonly site = inject(SitePresentationResource);
  protected readonly presentation = this.site.settings;
  protected readonly siteName = this.site.displayName;

  constructor() {
    const seo = inject(ArchiveSeo);
    const locale = inject(InterfaceLocaleStore);
    inject(DestroyRef).onDestroy(() => seo.clear());
    effect(() =>
      seo.set(
        locale.text('Начало'),
        locale.text('Дигитален архив на снимки, документи и лични истории.'),
        '/',
      ),
    );
  }
}
