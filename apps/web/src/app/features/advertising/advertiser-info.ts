import { TranslatePipe } from '../../core/localization/translate.pipe';
import { ChangeDetectionStrategy, Component, effect, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NbCardModule } from '@nebular/theme';
import { Title } from '@angular/platform-browser';
import { InterfaceLocaleStore } from '../../core/localization/interface-locale.store';
import { SitePresentationResource } from '../../core/site-presentation/site-presentation.resource';

@Component({
  imports: [NbCardModule, RouterLink, TranslatePipe],
  template: `
    <nb-card>
      <nb-card-body>
        <h1>{{ 'За рекламодатели' | t }}</h1>
        <p>
          {{ 'Партньорствата подпомагат публикуването и съхранението на българския архив.' | t }}
        </p>
        <h2>{{ 'Позиции и условия' | t }}</h2>
        <ul>
          <li>
            {{ 'Банер на началната страница или до конкретен епизод, тема или категория.' | t }}
          </li>
          <li>{{ 'Изображение с уредени права, кратък текст и HTTPS адрес.' | t }}</li>
          <li>{{ 'Договорен период и дневен отчет за показвания и кликвания.' | t }}</li>
        </ul>
        @if (site().supportContact; as email) {
          <p>
            <a [href]="'mailto:' + email">{{ 'Пиши ни за партньорство' | t }}</a>
          </p>
        } @else {
          <p>{{ 'Контактът за партньорства ще бъде публикуван тук.' | t }}</p>
        }
        <a routerLink="/archive">{{ 'Към архива' | t }}</a>
      </nb-card-body>
    </nb-card>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdvertiserInfo {
  protected readonly site = inject(SitePresentationResource).settings;

  constructor() {
    const title = inject(Title);
    const locale = inject(InterfaceLocaleStore);
    effect(() => title.setTitle(locale.text('За рекламодатели')));
  }
}
