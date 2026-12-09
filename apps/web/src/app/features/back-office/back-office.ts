import { TranslatePipe } from '../../core/localization/translate.pipe';
import { AsyncPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { NbAlertModule, NbButtonModule, NbIconModule, NbSpinnerModule } from '@nebular/theme';
import { catchError, map, of } from 'rxjs';
import type { BackOfficePrincipal } from '../../api/generated/models/back-office-principal';
import { BackOfficeService } from '../../api/generated/services/back-office.service';
import { problemCode } from '../../core/auth/auth-errors';
import { SessionSignOut } from '../../core/auth/session-sign-out';
import { SiteLocalePicker } from '../../core/localization/site-locale-picker';
import { SitePresentationResource } from '../../core/site-presentation/site-presentation.resource';

const groups = [
  {
    label: 'Редакция',
    links: [
      {
        label: 'Материали',
        path: '/admin/materials',
        icon: 'file-text-outline',
        query: { stage: 'Submitted' },
      },
      { label: 'Сигнали', path: '/admin/moderation', icon: 'flag-outline' },
      { label: 'Каталог', path: '/admin/catalog', icon: 'layers-outline' },
      {
        label: 'Медии',
        path: '/admin/media',
        icon: 'image-outline',
        permission: 'Editorial.Manage',
      },
      {
        label: 'Преводи за преглед',
        path: '/admin/translations',
        icon: 'globe-outline',
        permission: 'Editorial.Manage',
      },
    ],
  },
  {
    label: 'Управление',
    links: [
      {
        label: 'Потребители',
        path: '/admin/users',
        icon: 'people-outline',
        permission: 'Users.Manage',
      },
      {
        label: 'Реклами и спонсори',
        path: '/admin/advertising',
        icon: 'volume-up-outline',
        permission: 'Advertising.Manage',
      },
      {
        label: 'Настройки на сайта',
        path: '/admin/settings',
        icon: 'settings-outline',
        permission: 'SiteSettings.Manage',
      },
    ],
  },
  {
    label: 'Система',
    links: [
      {
        label: 'Файлови хранилища',
        path: '/admin/storage',
        icon: 'hard-drive-outline',
        permission: 'Storage.Manage',
      },
      {
        label: 'Одитен журнал',
        path: '/admin/audit',
        icon: 'shield-outline',
        permission: 'Audit.Read',
      },
      {
        label: 'Задачи и бекъпи',
        path: '/admin/operations',
        icon: 'activity-outline',
        permission: 'Operations.Manage',
      },
    ],
  },
];

const roleNames = { Editor: 'Редактор', Administrator: 'Администратор' };

function hasBackOfficeAccess(
  principal: BackOfficePrincipal | null,
): principal is BackOfficePrincipal {
  if (!principal || typeof principal.displayName !== 'string') return false;
  if (!Array.isArray(principal.permissions) || !principal.permissions.includes('BackOffice.Access'))
    return false;
  if (principal.role === 'Editor') return true;
  if (principal.role !== 'Administrator' || !principal.mfaVerifiedAtUtc) return false;
  return Number.isFinite(Date.parse(principal.mfaVerifiedAtUtc));
}

@Component({
  imports: [
    AsyncPipe,
    RouterLink,
    NbAlertModule,
    NbButtonModule,
    NbIconModule,
    NbSpinnerModule,
    RouterLinkActive,
    RouterOutlet,
    SiteLocalePicker,
    TranslatePipe,
  ],
  templateUrl: './back-office.html',
  styleUrl: './back-office.scss',
})
export class BackOffice {
  protected readonly roles = roleNames;
  protected readonly groups = groups;
  protected readonly siteName = inject(SitePresentationResource).displayName;
  protected readonly signOut = inject(SessionSignOut);
  protected readonly navigationOpen = signal(false);

  protected readonly access$ = inject(BackOfficeService)
    .getBackOfficePrincipal()
    .pipe(
      map((principal) =>
        hasBackOfficeAccess(principal)
          ? { kind: 'allowed' as const, principal }
          : { kind: 'forbidden' as const },
      ),
      catchError((error: unknown) => {
        if (error instanceof HttpErrorResponse) {
          if (error.status === 401) return of({ kind: 'signed-out' as const });
          if (error.status === 403) {
            return of({
              kind:
                problemCode(error) === 'mfa_required'
                  ? ('mfa-required' as const)
                  : ('forbidden' as const),
            });
          }
        }
        return of({ kind: 'unavailable' as const });
      }),
    );
}
