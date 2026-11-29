import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NbCardModule } from '@nebular/theme';
import { SitePresentationResource } from '../../core/site-presentation/site-presentation.resource';

@Component({
  imports: [NbCardModule, RouterLink],
  template: `
    <nb-card>
      <nb-card-body>
        <h1>За рекламодатели</h1>
        <p>Партньорствата подпомагат публикуването и съхранението на българския архив.</p>
        <h2>Позиции и условия</h2>
        <ul>
          <li>Банер на началната страница или до конкретен епизод, тема или категория.</li>
          <li>Изображение с уредени права, кратък текст и HTTPS адрес.</li>
          <li>Договорен период и дневен отчет за показвания и кликвания.</li>
        </ul>
        @if (site().supportContact; as email) {
          <p><a [href]="'mailto:' + email">Пиши ни за партньорство</a></p>
        } @else {
          <p>Контактът за партньорства ще бъде публикуван тук.</p>
        }
        <a routerLink="/archive">Към архива</a>
      </nb-card-body>
    </nb-card>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdvertiserInfo {
  protected readonly site = inject(SitePresentationResource).settings;
}
