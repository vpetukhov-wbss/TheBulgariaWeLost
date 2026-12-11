import type { Routes, UrlMatcher, UrlSegment } from '@angular/router';
import { backOfficeGuard, signedInGuard } from './core/auth/auth.guard';

const authPage = () => import('./features/auth/auth-page').then((m) => m.AuthPage);
const authorWorkspace = () =>
  import('./features/author/author-workspace').then((m) => m.AuthorWorkspace);
const materialComposer = () =>
  import('./features/author/material-composer').then((m) => m.MaterialComposer);

const archivePage = () => import('./features/archive/archive-page').then((m) => m.ArchivePage);

const projectPage = () => import('./features/project/project-page').then((m) => m.ProjectPage);

const publishedMaterial: UrlMatcher = (segments) => {
  const [collection, slug, locale] = segments;
  if (collection?.path !== 'materials' || !slug || segments.length > 3) return null;
  const posParams: Record<string, UrlSegment> = { slug };
  if (locale) posParams['locale'] = locale;
  return { consumed: segments, posParams };
};

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    title: 'Atlas of Decades',
    loadComponent: () => import('./features/portal/portal-home').then((m) => m.PortalHome),
  },
  {
    path: 'bulgaria',
    pathMatch: 'full',
    loadComponent: () => import('./home').then((m) => m.Home),
  },
  { path: 'archive', pathMatch: 'full', loadComponent: archivePage },
  { path: 'episodes', data: { episodes: true }, loadComponent: archivePage },
  { path: 'archive/periods', data: { periods: true }, loadComponent: archivePage },
  { path: 'archive/:kind/:slug', loadComponent: archivePage },
  { path: 'archive/:kind', loadComponent: archivePage },
  {
    path: 'advertisers',
    title: 'За рекламодатели',
    loadComponent: () =>
      import('./features/advertising/advertiser-info').then((m) => m.AdvertiserInfo),
  },
  { path: 'about', data: { page: 'about' }, loadComponent: projectPage },
  { path: 'support', data: { page: 'support' }, loadComponent: projectPage },
  { path: 'contribute', data: { page: 'contribute' }, loadComponent: projectPage },
  { path: 'privacy', data: { page: 'privacy' }, loadComponent: projectPage },
  { path: 'report', data: { page: 'report' }, loadComponent: projectPage },
  { path: 'login', data: { action: 'login' }, loadComponent: authPage },
  { path: 'register', data: { action: 'register' }, loadComponent: authPage },
  { path: 'forgot-password', data: { action: 'forgot' }, loadComponent: authPage },
  { path: 'password-change', data: { action: 'reset' }, loadComponent: authPage },
  { path: 'confirm-email', data: { action: 'confirm' }, loadComponent: authPage },
  { path: 'confirm-new-email', data: { action: 'confirm-new' }, loadComponent: authPage },
  { path: 'account/materials/new', canActivate: [signedInGuard], loadComponent: materialComposer },
  {
    path: 'account/materials/:id/translations',
    canActivate: [signedInGuard],
    loadComponent: () =>
      import('./features/translations/translation-composer').then((m) => m.TranslationComposer),
  },
  { path: 'account/materials/:id', canActivate: [signedInGuard], loadComponent: materialComposer },
  { path: 'account/materials', canActivate: [signedInGuard], loadComponent: authorWorkspace },
  {
    path: 'account/saved',
    canActivate: [signedInGuard],
    data: { saved: true },
    loadComponent: authorWorkspace,
  },
  {
    matcher: publishedMaterial,
    loadComponent: () =>
      import('./features/author/published-material-page').then((m) => m.PublishedMaterialPage),
  },
  {
    path: 'account/privacy',
    canActivate: [signedInGuard],
    loadComponent: () => import('./features/account/account-privacy').then((m) => m.AccountPrivacy),
  },
  {
    path: 'account',
    canActivate: [signedInGuard],
    loadComponent: () => import('./features/account/account').then((m) => m.Account),
  },
  {
    path: 'media/upload',
    canActivate: [signedInGuard],
    loadComponent: () =>
      import('./features/media/pages/media-upload-page').then((m) => m.MediaUploadPage),
  },
  {
    path: 'admin',
    canActivateChild: [backOfficeGuard],
    loadChildren: () =>
      import('./features/editorial/editorial.routes').then((m) => m.editorialRoutes),
  },
  {
    path: 'mfa',
    canActivate: [signedInGuard],
    loadComponent: () => import('./features/auth/mfa-page').then((m) => m.MfaPage),
  },
  {
    path: 'forbidden',
    loadComponent: () => import('./features/auth/forbidden-page').then((m) => m.ForbiddenPage),
  },
  { path: '**', loadComponent: () => import('./not-found').then((m) => m.NotFound) },
];
