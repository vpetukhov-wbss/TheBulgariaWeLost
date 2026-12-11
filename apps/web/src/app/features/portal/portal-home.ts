import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '../../core/localization/translate.pipe';

@Component({
  imports: [RouterLink, TranslatePipe],
  templateUrl: './portal-home.html',
  styleUrl: './portal-home.scss',
})
export class PortalHome {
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
}
