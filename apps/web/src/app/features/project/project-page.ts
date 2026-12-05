import { TranslatePipe } from '../../core/localization/translate.pipe';
import { InterfaceLocaleStore } from '../../core/localization/interface-locale.store';
import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { NbButtonModule, NbCardModule } from '@nebular/theme';
import { SitePresentationResource } from '../../core/site-presentation/site-presentation.resource';
import { ArchiveSeo } from '../archive/archive-seo';

const pages = {
  about: {
    title: 'За проекта',
    description: 'Дигитален архив за историята на България, личните спомени и източниците зад тях.',
  },
  support: {
    title: 'Подкрепи архива',
    description: 'Доброволно дарение за сървърите, съхранението и резервните копия на архива.',
  },
  contribute: {
    title: 'Правила за принос',
    description: 'Как да подготвиш материал за архива, да посочиш източници и да уредиш правата.',
  },
  privacy: {
    title: 'Поверителност',
    description: 'Какви данни използва архивът и как да изпратиш запитване за лични данни.',
  },
  report: {
    title: 'Подай сигнал',
    description: 'Как да съобщиш за оспорени права, лични данни или неточност в архивен материал.',
  },
} as const;

@Component({
  imports: [RouterLink, NbButtonModule, NbCardModule, TranslatePipe],
  templateUrl: './project-page.html',
  styleUrl: './project-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProjectPage {
  protected readonly page = inject(ActivatedRoute).snapshot.data['page'] as keyof typeof pages;
  protected readonly title = pages[this.page].title;
  protected readonly site = inject(SitePresentationResource).settings;
  // The same public payment destination is used on yarp-dev.
  protected readonly revolutDonationUrl = 'https://revolut.me/vladim993n';

  constructor() {
    const seo = inject(ArchiveSeo);
    const locale = inject(InterfaceLocaleStore);
    effect(() =>
      seo.set(locale.text(this.title), locale.text(pages[this.page].description), '/' + this.page),
    );
    inject(DestroyRef).onDestroy(() => seo.clear());
  }
}
