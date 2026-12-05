import { expect, test } from '@playwright/test';

test('shows project policies to guests and leads them to report a published material', async ({
  page,
}) => {
  const slug = 'published-editorial-example';
  const material = {
    id: '019a9451-2b60-7000-8000-000000001123',
    slug,
    title: 'България в три преброявания',
    type: 'Episode',
    language: 'bg',
    summary: 'Епизод с проверени източници.',
  };
  let reports = 0;
  await page.route('**/api/**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/site-settings') {
      return route.fulfill({
        json: {
          siteName: 'България, която изгубихме',
          supportContact: 'archive@example.test',
          footerLinks: [],
          featuredMaterials: [],
          socialLinks: [],
          banners: [],
        },
      });
    }
    if (path === '/api/v1/ads/placement') return route.fulfill({ json: {} });
    if (path === '/api/v1/archive/search') return route.fulfill({ json: { items: [material] } });
    if (path === '/api/v1/materials/' + slug) {
      return route.fulfill({
        json: {
          ...material,
          revisionNumber: 1,
          content: { title: material.title, summary: material.summary },
        },
      });
    }
    if (path === '/api/v1/materials/' + slug + '/reports') {
      expect(request.headers()['authorization']).toBeUndefined();
      expect(request.postDataJSON()).toEqual({ reasonCode: 'Privacy' });
      reports++;
      return route.fulfill({ status: 202 });
    }
    return route.fulfill({ status: 404 });
  });

  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/');
  const footer = page.getByRole('navigation', { name: 'Връзки за проекта' });
  await footer.getByRole('link', { name: 'За проекта' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'За проекта' })).toBeVisible();
  await page.getByRole('link', { name: 'Виж правилата за принос' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Правила за принос' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Предложи материал' })).toHaveAttribute(
    'href',
    '/account/materials/new',
  );

  await footer.getByRole('link', { name: 'Поверителност' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Поверителност' })).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Контакт за въпроси за поверителността' }),
  ).toHaveAttribute('href', 'mailto:archive@example.test');
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', /\/privacy$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  await footer.getByRole('link', { name: 'Подай сигнал' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Подай сигнал' })).toBeVisible();
  await page.getByRole('link', { name: 'Намери материала в архива' }).click();
  await page.getByRole('link', { name: material.title }).click();
  await page.getByRole('button', { name: 'Подай сигнал', exact: true }).press('Enter');
  await page.getByLabel('Причина за сигнала').selectOption('Privacy');
  await page.getByRole('button', { name: 'Изпрати сигнала' }).click();
  await expect(page.getByText('Сигналът е приет за редакторски преглед.')).toBeVisible();
  expect(reports).toBe(1);
});

test('offers the archive donation options in Bulgarian and English on a mobile viewport', async ({
  page,
}) => {
  await page.route('**/api/**', (route) => route.fulfill({ status: 404 }));
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/');

  await page.getByRole('link', { name: 'Подкрепи архива' }).press('Enter');
  await expect(page).toHaveURL(/\/support$/);
  await expect(page.getByRole('heading', { name: 'Подкрепи архива' })).toBeVisible();
  await expect(page.getByText('резервни копия', { exact: false })).toBeVisible();

  const first = page.getByRole('link', { name: 'Дари 5 € чрез Revolut' });
  const second = page.getByRole('link', { name: 'Дари 10 € чрез Revolut' });
  const recipient = new URL((await first.getAttribute('href')) ?? '');
  const secondRecipient = new URL((await second.getAttribute('href')) ?? '');
  expect(recipient.origin).toBe('https://revolut.me');
  expect(recipient.pathname).toMatch(/^\/[a-z0-9._-]+$/i);
  expect(recipient.search).toBe('?amount=500');
  expect(secondRecipient.origin + secondRecipient.pathname).toBe(
    recipient.origin + recipient.pathname,
  );
  expect(secondRecipient.search).toBe('?amount=1000');
  await expect(first).toHaveAttribute('target', '_blank');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  await page.getByLabel('Език на сайта').selectOption('en');
  await expect(page.getByRole('heading', { name: 'Support the archive' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Donate €5 via Revolut' })).toHaveAttribute(
    'href',
    recipient.href,
  );
});
