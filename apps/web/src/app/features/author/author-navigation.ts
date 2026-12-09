import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { TranslatePipe } from '../../core/localization/translate.pipe';

@Component({
  selector: 'app-author-navigation',
  imports: [RouterLink, RouterLinkActive, TranslatePipe],
  template: `
    <nav [attr.aria-label]="'Авторско пространство' | t">
      <a
        routerLink="/account"
        routerLinkActive="current"
        ariaCurrentWhenActive="page"
        [routerLinkActiveOptions]="{ exact: true }"
        >{{ 'Моят профил' | t }}</a
      >
      <a
        routerLink="/account/materials"
        routerLinkActive="current"
        ariaCurrentWhenActive="location"
      >
        {{ 'Моите материали' | t }}
      </a>
      <a routerLink="/account/saved" routerLinkActive="current" ariaCurrentWhenActive="page">
        {{ 'Запазени материали' | t }}
      </a>
    </nav>
  `,
  styles: `
    nav {
      display: flex;
      flex-wrap: wrap;
      gap: 5px 9px;
      padding: 6px 12px;
      margin-block-end: 20px;
      border: 1px solid var(--archive-border);
      border-radius: 5px;
      background: var(--archive-paper);
      font-size: 13px;
      font-weight: 600;
    }
    a {
      color: var(--archive-muted);
      border-radius: 4px;
      padding: 8px 10px;
    }
    a.current {
      color: var(--archive-blue);
      background: var(--archive-tint);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AuthorNavigation {}
