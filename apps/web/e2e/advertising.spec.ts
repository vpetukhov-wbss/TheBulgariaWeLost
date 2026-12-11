import { expect, test } from '@playwright/test';
import type { AdInteraction } from '../src/app/api/generated/models/ad-interaction';

const mediaAssetId = '019a9451-2b60-7000-8000-000000001001';
const grant = 'fixture-delivery-grant';
const advertiser = {
  id: '019a9451-2b60-7000-8000-000000001002',
  name: 'Архивна книжарница',
  contact: 'sponsor@example.test',
  active: true,
  version: 1,
};
const campaign = {
  id: '019a9451-2b60-7000-8000-000000001003',
  name: 'Архивни издания',
  advertiserId: advertiser.id,
  placement: 'Home',
  startsAtUtc: '2026-11-16T10:00:00.000Z',
  endsAtUtc: '2027-12-31T10:00:00.000Z',
  creative: {
    mediaAssetId,
    text: 'Архивни издания',
    destinationUrl: 'https://example.test/sponsor',
  },
  reviewStatus: 'InReview',
  version: 2,
};

test('shows one labelled public banner, counts impressions and does not send an account token', async ({
  page,
}) => {
  await page.route('**/api/v1/site-settings', (route) =>
    route.fulfill({
      json: {
        siteName: 'България, която изгубихме',
        supportContact: 'archive@example.test',
        banners: [],
        footerLinks: [],
        socialLinks: [],
        featuredMaterials: [],
      },
    }),
  );
  await page.route('**/api/v1/ads/placement?*', (route) => {
    expect(new URL(route.request().url()).searchParams.get('placement')).toBe('Home');
    expect(route.request().headers()['authorization']).toBeUndefined();
    return route.fulfill({ json: { ad: { ...campaign.creative, grant } } });
  });
  await page.route('**/media/v1/assets/**', (route) => {
    expect(new URL(route.request().url()).searchParams.get('grant')).toBe(grant);
    return route.fulfill({ path: 'src/mock-assets/train.jpg' });
  });
  const events: AdInteraction[] = [];
  await page.route('**/api/v1/ads/interactions', (route) => {
    events.push(route.request().postDataJSON() as AdInteraction);
    return route.fulfill({ status: 204, body: '' });
  });
  await page.route('https://example.test/**', (route) => route.fulfill({ body: 'Sponsor' }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/bulgaria');
  const slot = page.getByRole('complementary', { name: 'Реклама' });
  await expect(slot).toBeVisible();
  await expect
    .poll(() => slot.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  const link = slot.getByRole('link', { name: /Архивни издания/ });
  await expect(link).toHaveAttribute('rel', /sponsored/);
  await link.scrollIntoViewIfNeeded();
  await expect.poll(() => events).toEqual([{ grant, event: 'Impression' }]);
  await link.press('Enter');
  await expect.poll(() => events).toContainEqual({ grant, event: 'Click' });
  await page.getByRole('link', { name: 'За рекламодатели' }).click();
  await expect(page.getByRole('heading', { name: 'За рекламодатели' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Пиши ни за партньорство' })).toHaveAttribute(
    'href',
    'mailto:archive@example.test',
  );
});

test('lets an administrator approve an advertisement and view aggregated daily metrics', async ({
  page,
}) => {
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const user = {
      id: advertiser.id,
      role: 'Administrator',
      email: 'admin@example.test',
      firstName: 'Мария',
      lastName: 'Иванова',
      mfaEnabled: true,
    };
    if (path === '/api/v1/auth/email/login') {
      const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const header = encode({ alg: 'HS256', typ: 'JWT' });
      const payload = encode({
        id: user.id,
        role: user.role,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      return route.fulfill({
        json: {
          token: [header, payload, 'fixture-signature'].join('.'),
          refreshToken: 'fixture-admin-refresh',
          tokenExpires: Date.now() + 3600_000,
          user,
        },
      });
    }
    if (path === '/api/v1/auth/me') return route.fulfill({ json: user });
    if (path === '/api/admin/v1/me')
      return route.fulfill({
        json: {
          id: user.id,
          role: user.role,
          displayName: user.firstName,
          permissions: ['BackOffice.Access', 'Advertising.Manage'],
          mfaVerifiedAtUtc: new Date().toISOString(),
        },
      });
    if (path === '/api/admin/v1/advertisers') return route.fulfill({ json: [advertiser] });
    if (path === '/api/admin/v1/ad-campaigns/' + campaign.id)
      return route.fulfill({ json: campaign });
    if (path === '/api/v1/archive/search') return route.fulfill({ json: { items: [] } });
    if (path.endsWith('/transitions')) {
      expect(route.request().postDataJSON()).toEqual({ action: 'Approve', expectedVersion: 2 });
      return route.fulfill({ json: { ...campaign, reviewStatus: 'Approved', version: 3 } });
    }
    if (path.endsWith('/metrics')) {
      return route.fulfill({
        json: [{ day: '2026-11-29', placement: 'Home', impressions: 8, clicks: 2 }],
      });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto('/login');
  await page.getByLabel('Имейл').fill('admin@example.test');
  await page.getByLabel('Парола').fill('advertising-test-' + Date.now());
  await page.getByRole('button', { name: 'Влез' }).click();
  await expect(page).toHaveURL(/\/account$/);
  await page.goto('/admin/advertising/campaigns/' + campaign.id);
  await page.getByRole('button', { name: 'Одобри' }).click();
  await expect(page.getByText('Статус Одобрена')).toBeVisible();
  await page.getByRole('button', { name: 'Зареди отчета' }).click();
  const table = page.getByRole('table', { name: 'Обобщени данни по UTC дата и позиция' });
  await expect(table.getByRole('cell', { name: '8', exact: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: '2', exact: true })).toBeVisible();
});
