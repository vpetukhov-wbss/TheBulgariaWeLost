import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const material = {
  id: '019a9451-2b60-7000-8000-000000000975',
  slug: 'spomen-ot-1964',
  title: 'Спомен от 1964 г.',
  type: 'Story',
  language: 'bg',
  summary: 'Архивна история от Стара Загора.',
};
const image = {
  assetId: '019a9451-2b60-7000-8000-000000000977',
  alternativeText: 'Архивна снимка на локомотив',
  creditLine: 'Държавна агенция „Архиви“',
};
const place = {
  id: '019a9451-2b60-7000-8000-000000000976',
  kind: 'places',
  name: 'Стара Загора',
  slug: 'stara-zagora',
};
const publishedMaterial = {
  ...material,
  revisionNumber: 1,
  content: {
    title: material.title,
    summary: material.summary,
    historicalYear: 1964,
    categoryIds: [],
    topicIds: [],
    sourceIds: [],
    mediaRefs: [],
    rights: { publicDisplayAllowed: true, statement: 'Проверено' },
  },
};

async function fixtures(page: Page) {
  await page.route('**/media/v1/assets/**', (route) => {
    return route.fulfill({ path: 'src/mock-assets/train.jpg', contentType: 'image/jpeg' });
  });
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/v1/archive/search') {
      const q = url.searchParams.get('q');
      if (q === 'грешка') return route.fulfill({ status: 503, json: {} });
      return route.fulfill({
        json: { items: q === 'липсва' ? [] : [{ ...material, coverImage: image }] },
      });
    }
    if (url.pathname === '/api/v1/materials/' + material.slug) {
      return route.fulfill({ json: { ...publishedMaterial, images: [image] } });
    }
    if (
      url.pathname ===
      '/api/v1/materials/' + material.slug + '/images/' + image.assetId + '/preview-grant'
    ) {
      return route.fulfill({
        json: { assetId: image.assetId, variant: 'preview', grant: 'test-preview' },
      });
    }
    if (url.pathname === '/api/v1/catalog/places') {
      return route.fulfill({ json: { items: [place] } });
    }
    if (url.pathname === '/api/v1/catalog/places/' + place.slug) {
      return route.fulfill({ json: { ...place, fields: {} } });
    }
    if (url.pathname === '/api/v1/site-settings') {
      return route.fulfill({
        json: {
          siteName: 'България, която изгубихме',
          banners: [],
          featuredMaterials: [{ ...material, coverImage: image }],
          footerLinks: [],
          socialLinks: [],
        },
      });
    }
    return route.fulfill({ status: 404, json: {} });
  });
}

test('the portal keeps the chosen language and separates edition links on a narrow screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await fixtures(page);
  await page.goto('/');
  const picker = page.getByRole('combobox', { name: 'Език на сайта' });
  await expect(picker).toBeInViewport();
  await picker.selectOption('en');
  const editions = page.getByRole('list', { name: 'Archive editions' });
  await expect(editions.getByRole('link')).toHaveCount(1);
  await expect(editions.getByText('In preparation')).toHaveCount(5);
  const cards = editions.getByRole('listitem');
  await expect(cards).toHaveCount(6);
  expect(
    await cards.evaluateAll((items) => items.every((item) => item.scrollWidth <= item.clientWidth)),
  ).toBe(true);
  const canonical = page.locator('link[rel=canonical]');
  const origin = new URL(page.url()).origin;
  await expect(canonical).toHaveAttribute('href', origin + '/');
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute(
    'content',
    'Photographs, documents and personal stories from different countries and decades.',
  );
  await editions.getByRole('link', { name: /Bulgaria/ }).click();
  await expect(page).toHaveURL(/\/bulgaria$/);
  await expect(page.getByRole('heading', { name: 'The Bulgaria We Lost' })).toBeVisible();
  await expect(canonical).toHaveAttribute('href', origin + '/bulgaria');
  await expect(page.getByRole('combobox', { name: 'Site language' })).toHaveValue('en');
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('link', { name: 'All editions' }).click();
  await expect(page).toHaveTitle('Atlas of Decades');
  await expect(canonical).toHaveAttribute('href', origin + '/');
  await expect(page.getByRole('combobox', { name: 'Site language' })).toHaveValue('en');
  await editions.getByRole('link', { name: /Bulgaria/ }).click();
  await expect(page.getByRole('button', { name: 'Menu', exact: true })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
});

test('the archive retains shareable filters after keyboard navigation and back', async ({
  page,
}) => {
  await fixtures(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Избери издание' })).toBeVisible();
  const editions = page.getByRole('list', { name: 'Издания на архива' });
  await expect(editions.getByRole('listitem')).toHaveCount(6);
  await expect(editions.getByText('В подготовка')).toHaveCount(5);
  await expect(page.locator('.archive-photo img')).not.toHaveJSProperty('naturalWidth', 0);
  const bulgaria = editions.getByRole('link', { name: /България/ });
  await bulgaria.press('Enter');
  await expect(page).toHaveURL(/\/bulgaria$/);
  await page.getByRole('link', { name: 'Всички материали' }).click();
  const result = page.getByRole('link', { name: material.title });
  await expect(result).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Търси в архива' });
  await search.fill('Спомен');
  await page.getByLabel('От година').fill('1964');
  await search.press('Enter');
  await expect(page).toHaveURL(
    (url) => url.searchParams.get('q') === 'Спомен' && url.searchParams.get('fromYear') === '1964',
  );
  await result.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: material.title })).toBeVisible();
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute(
    'href',
    /\/materials\/spomen-ot-1964$/,
  );
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute(
    'content',
    material.summary,
  );
  await page.goBack();
  await expect(search).toHaveValue('Спомен');
  await expect(page.getByLabel('От година')).toHaveValue('1964');
  await expect(result).toBeVisible();
});

test('mobile archive opens places and renders empty, unavailable and retry states', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtures(page);
  await page.goto('/archive/places');
  const request = page.waitForRequest((request) => request.url().includes('placeId=' + place.id));
  await page.getByRole('link', { name: place.name }).click();
  await request;
  await expect(page.getByRole('heading', { name: place.name })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.goto('/archive/periods?q=липсва');
  await expect(page.getByText('Няма материали по тези филтри.')).toBeVisible();
  await page.goto('/archive?q=грешка');
  await expect(page.getByRole('button', { name: 'Опитай отново' })).toBeVisible();
  await page.goto('/materials/withdrawn');
  await expect(page.getByText('Материалът е свален или вече е недостъпен.')).toBeVisible();
  await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', 'noindex,follow');
});

test('mobile production routes use the archive layout and load published image previews', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 960 });
  await fixtures(page);
  await page.goto('/');
  const chooser = page.getByRole('list', { name: 'Издания на архива' });
  await expect(chooser).toBeVisible();
  await expect(chooser.locator('img')).toHaveCount(6);
  await expect
    .poll(() =>
      chooser
        .locator('img')
        .evaluateAll((flags) => flags.every((flag) => (flag as HTMLImageElement).naturalWidth > 0)),
    )
    .toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await chooser.getByRole('link', { name: /България/ }).click();
  const nav = page.getByRole('navigation', { name: 'Основна навигация' });
  const menu = page.getByRole('button', { name: 'Меню', exact: true });
  await expect(nav).toBeHidden();
  await menu.click();
  await expect(nav.getByRole('link', { name: 'Епизоди', exact: true })).toBeVisible();
  await nav.getByRole('link', { name: 'Архив', exact: true }).focus();
  await page.keyboard.press('Escape');
  await expect(nav).toBeHidden();
  await expect(menu).toBeFocused();
  await expect(page.locator('.hero img')).toHaveJSProperty('complete', true);
  await expect(page.locator('.hero img')).not.toHaveJSProperty('naturalWidth', 0);
  await expect(page.locator('.featured app-archive-result-card img')).toBeVisible();

  const query = page.getByRole('searchbox', { name: 'Търси в архива' });
  await query.fill('Спомен');
  await query.press('Enter');
  await expect(page).toHaveURL(/archive\?q=/);
  await expect(page.getByRole('heading', { name: 'Резултати за „Спомен“' })).toBeVisible();
  await expect(page.getByLabel('От година')).toBeHidden();
  await page.getByRole('button', { name: 'Филтри' }).click();
  await expect(page.getByLabel('От година')).toBeVisible();
  await page.getByRole('link', { name: material.title }).click();
  await expect(page.getByRole('img', { name: image.alternativeText })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Източник и права' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
