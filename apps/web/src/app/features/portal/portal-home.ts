import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { InterfaceLocaleStore } from '../../core/localization/interface-locale.store';
import { TranslatePipe } from '../../core/localization/translate.pipe';
import { ArchiveSeo } from '../archive/archive-seo';

@Component({
  imports: [RouterLink, TranslatePipe],
  templateUrl: './portal-home.html',
  styleUrl: './portal-home.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PortalHome {
  protected readonly introduction =
    'Снимки, документи и лични истории от различни страни и десетилетия.';

  protected readonly bulgaria = {
    name: 'България',
    subtitle: 'България, която изгубихме',
    flag: 'bulgaria',
    path: '/bulgaria',
  };

  protected readonly plannedEditions = [
    { name: 'САЩ', subtitle: '50-те до 90-те години', flag: 'usa' },
    { name: 'Украйна', subtitle: 'Съветският период', flag: 'ukraine' },
    { name: 'Франция', subtitle: '50-те до 90-те години', flag: 'france' },
    { name: 'Германия', subtitle: '50-те до 90-те години', flag: 'germany' },
    { name: 'СССР', subtitle: '50-те години до 1991 г.', flag: 'ussr' },
  ];

  constructor() {
    const seo = inject(ArchiveSeo);
    const locale = inject(InterfaceLocaleStore);
    effect(() => seo.set('Atlas of Decades', locale.text(this.introduction), '/'));
    inject(DestroyRef).onDestroy(() => seo.clear());
  }
}
