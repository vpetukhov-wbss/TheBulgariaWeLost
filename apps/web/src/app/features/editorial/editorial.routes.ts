import type { Routes } from '@angular/router';
import { AdminUsersStore } from '../admin-users/admin-users.store';
import { AuditStore } from '../audit/audit.store';
import { ModerationStore } from '../moderation/moderation.store';

const catalogEntry = () => import('./catalog-entry').then((m) => m.CatalogEntry);
const storage = () => import('../storage/storage-page').then((m) => m.StoragePage);

const operations = () => import('../operations/operations-page').then((m) => m.OperationsPage);

const advertising = () =>
  import('../advertising/admin-advertising').then((m) => m.AdminAdvertising);
const advertisingPermission = 'Advertising.Manage';

const workspaceRoutes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    loadComponent: () =>
      import('../back-office/dashboard-overview').then((m) => m.DashboardOverview),
  },
  {
    path: 'materials',
    loadComponent: () => import('./material-queue').then((m) => m.MaterialQueue),
  },
  {
    path: 'materials/:id',
    loadComponent: () => import('./material-review').then((m) => m.MaterialReview),
  },
  {
    path: 'translations',
    data: { requiredPermission: 'Editorial.Manage' },
    loadComponent: () =>
      import('../translations/translation-queue').then((m) => m.TranslationQueue),
  },
  {
    path: 'translations/:id',
    data: { requiredPermission: 'Editorial.Manage' },
    loadComponent: () =>
      import('../translations/translation-review').then((m) => m.TranslationReview),
  },
  {
    path: 'media',
    data: { requiredPermission: 'Editorial.Manage' },
    loadComponent: () => import('../admin-media/admin-media-list').then((m) => m.AdminMediaList),
  },
  {
    path: 'media/:id',
    data: { requiredPermission: 'Editorial.Manage' },
    loadComponent: () =>
      import('../admin-media/admin-media-detail').then((m) => m.AdminMediaDetail),
  },
  { path: 'catalog', pathMatch: 'full', redirectTo: 'catalog/topics' },
  {
    path: 'catalog/:kind',
    loadComponent: () => import('./catalog-list').then((m) => m.CatalogList),
  },
  { path: 'catalog/:kind/new', loadComponent: catalogEntry },
  { path: 'catalog/:kind/:id', loadComponent: catalogEntry },
  {
    path: 'users',
    providers: [AdminUsersStore],
    children: [
      {
        path: '',
        pathMatch: 'full',
        data: { requiredPermission: 'Users.Manage' },
        loadComponent: () => import('../admin-users/admin-user-list').then((m) => m.AdminUserList),
      },
      {
        path: ':id',
        data: { requiredPermission: 'Users.Manage' },
        loadComponent: () =>
          import('../admin-users/admin-user-detail').then((m) => m.AdminUserDetail),
      },
    ],
  },
  {
    path: 'audit',
    providers: [AuditStore],
    data: { requiredPermission: 'Audit.Read' },
    children: [
      {
        path: '',
        pathMatch: 'full',
        loadComponent: () => import('../audit/audit-list').then((m) => m.AuditList),
      },
      {
        path: ':id',
        loadComponent: () => import('../audit/audit-detail').then((m) => m.AuditDetail),
      },
    ],
  },
  {
    path: 'storage',
    title: 'Файлови хранилища',
    data: { requiredPermission: 'Storage.Manage' },
    loadComponent: storage,
  },
  {
    path: 'storage/:id',
    title: 'Хранилище',
    data: { requiredPermission: 'Storage.Manage' },
    loadComponent: storage,
  },
  {
    path: 'operations',
    title: 'Задачи и бекъпи',
    data: { requiredPermission: 'Operations.Manage' },
    loadComponent: operations,
  },
  {
    path: 'operations/jobs/:id',
    title: 'Детайл на задача',
    data: { requiredPermission: 'Operations.Manage' },
    loadComponent: operations,
  },
  {
    path: 'advertising',
    pathMatch: 'full',
    data: { requiredPermission: advertisingPermission },
    loadComponent: advertising,
  },
  {
    path: 'advertising/advertisers/new',
    data: { requiredPermission: advertisingPermission, editor: 'advertiser' },
    loadComponent: advertising,
  },
  {
    path: 'advertising/advertisers/:id',
    data: { requiredPermission: advertisingPermission, editor: 'advertiser' },
    loadComponent: advertising,
  },
  {
    path: 'advertising/campaigns/new',
    data: { requiredPermission: advertisingPermission, editor: 'campaign' },
    loadComponent: advertising,
  },
  {
    path: 'advertising/campaigns/:id',
    data: { requiredPermission: advertisingPermission, editor: 'campaign' },
    loadComponent: advertising,
  },
  {
    path: 'settings',
    title: 'Настройки на сайта',
    data: { requiredPermission: 'SiteSettings.Manage' },
    loadComponent: () =>
      import('../site-settings/site-settings-page').then((m) => m.SiteSettingsPage),
  },
  {
    path: 'moderation',
    providers: [ModerationStore],
    children: [
      {
        path: '',
        pathMatch: 'full',
        loadComponent: () =>
          import('../moderation/moderation-queue').then((m) => m.ModerationQueue),
      },
      {
        path: ':id',
        loadComponent: () =>
          import('../moderation/moderation-detail').then((m) => m.ModerationDetail),
      },
    ],
  },
];

export const editorialRoutes: Routes = [
  {
    path: '',
    loadComponent: () => import('../back-office/back-office').then((m) => m.BackOffice),
    children: workspaceRoutes,
  },
];
