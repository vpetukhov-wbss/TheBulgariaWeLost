import { expect, test } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import type { MaterialDetail } from '../src/app/api/generated/models/material-detail';
import type { LocalePreferences } from '../src/app/api/generated/models/locale-preferences';
import type { UpdateMaterialDraftRequest } from '../src/app/api/generated/models/update-material-draft-request';

const account = {
  id: '019a9451-2b60-7000-8000-000000000001',
  email: 'author@example.test',
  firstName: 'Мария',
  lastName: 'Димова',
  role: 'User',
  mfaEnabled: false,
};
const id = '019a9451-2b60-7000-8000-000000000002';
const options = {
  categoryIds: { id: '019a9451-2b60-7000-8000-000000000003', label: 'Индустрия' },
  topicIds: { id: '019a9451-2b60-7000-8000-000000000004', label: 'Фабрики' },
  sourceIds: { id: '019a9451-2b60-7000-8000-000000000005', label: 'Личен архив' },
};
const root = '/api/v1/author/materials';
const saved = '/api/v1/account/saved-materials';

function respond(route: Route, status: number, json: unknown, headers?: Record<string, string>) {
  return route.fulfill({ status, json, headers });
}

async function mockApi(page: Page) {
  const defaultPreferences: LocalePreferences = { interfaceLocale: 'bg', readingLocale: null };
  const state = {
    created: false,
    saved: false,
    preferences: defaultPreferences,
    detail: {
      id,
      slug: 'stara-fabrika',
      type: 'Story',
      language: 'bg',
      authorId: account.id,
      status: 'Unpublished',
      workingStatus: 'Draft',
      publicVisibility: false,
      version: 1,
      updatedAtUtc: new Date().toISOString(),
      draft: {
        title: 'Спомен от фабриката',
        blocks: [],
        categoryIds: [],
        topicIds: [],
        sourceIds: [],
        mediaRefs: [],
        rights: { publicDisplayAllowed: false, statement: 'Not reviewed.' },
      },
      allowedActions: ['SubmitForReview'],
      publicationBlockers: ['content_required'],
    } as MaterialDetail,
  };
  const headers = () => ({ etag: `"material-${id}-v${state.detail.version}"` });
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const method = request.method();
    const { pathname: path } = new URL(request.url());
    if (path === '/api/v1/auth/email/login') {
      const exp = Math.floor(Date.now() / 1_000) + 3600;
      const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
      return respond(route, 200, {
        token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ id: account.id, role: 'User', exp })}.test-signature`,
        refreshToken: 'ephemeral-test-refresh',
        tokenExpires: exp * 1000,
        user: account,
      });
    }
    if (path === '/api/v1/auth/me') return respond(route, 200, account);
    if (path === '/api/v1/auth/me/locale-preferences') {
      expect(request.headers()['authorization']).toMatch(/^Bearer \S+$/);
      if (method === 'PATCH') {
        const body = request.postDataJSON() as Partial<LocalePreferences>;
        expect(Object.keys(body)).toEqual(['interfaceLocale']);
        state.preferences = { ...state.preferences, ...body };
      }
      return respond(route, 200, state.preferences);
    }
    if (path === root && method === 'GET') {
      return respond(route, 200, {
        items: state.created ? [{ ...state.detail, title: state.detail.draft.title }] : [],
      });
    }
    if (path === root && method === 'POST') {
      state.created = true;
      return respond(route, 201, state.detail, headers());
    }
    if (path === `${root}/${id}` && method === 'GET')
      return respond(route, 200, state.detail, headers());
    if (path === `${root}/${id}` && method === 'PATCH') {
      if (request.headers()['if-match'] !== headers().etag)
        return respond(route, 412, { code: 'version_conflict' });
      const { changeSummary: _changeSummary, ...draft } =
        request.postDataJSON() as UpdateMaterialDraftRequest;
      state.detail.draft = { ...state.detail.draft, ...draft };
      state.detail.version += 1;
      state.detail.publicationBlockers = [];
      return respond(route, 200, state.detail, headers());
    }
    if (path === `${root}/${id}/submissions`) {
      expect(request.postDataJSON()).toEqual({
        expectedVersion: state.detail.version,
        youtubePublicationAllowed: true,
      });
      state.detail.version += 1;
      state.detail.workingStatus = 'Submitted';
      state.detail.allowedActions = [];
      return respond(route, 200, state.detail, headers());
    }
    if (path.startsWith('/api/v1/author/catalog-options/')) {
      const field = path.split('/').at(-1) as keyof typeof options;
      return respond(route, 200, { items: [options[field]] });
    }
    if (path === '/api/v1/materials/stara-fabrika') {
      return respond(route, 200, {
        ...state.detail,
        content: { ...state.detail.draft, body: 'Историята на квартала.' },
      });
    }
    if (path === saved) {
      return respond(route, 200, {
        items: state.saved
          ? [
              {
                id,
                slug: state.detail.slug,
                title: state.detail.draft.title,
                savedAtUtc: state.detail.updatedAtUtc,
              },
            ]
          : [],
      });
    }
    if (path === `${saved}/${id}`) {
      state.saved = method === 'PUT';
      return route.fulfill({ status: 204 });
    }
    return respond(route, 404, { code: 'not_found' });
  });
  return state;
}

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Имейл').fill(account.email);
  await page.getByLabel('Парола').fill(`author-test-${Date.now()}`);
  await page.getByRole('button', { name: 'Влез' }).click();
  await expect(page).toHaveURL(/\/account$/);
}

test('switches the guest interface with the keyboard and keeps the material address and text', async ({
  page,
}) => {
  await mockApi(page);
  await page.route('**/api/v1/site-settings', (route) =>
    respond(route, 200, {
      siteName: 'Архив',
      banners: [],
      featuredMaterials: [],
      footerLinks: [],
      socialLinks: [],
    }),
  );
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/materials/stara-fabrika?locale=de');
  await expect(page.getByRole('heading', { name: 'Спомен от фабриката' })).toHaveAttribute(
    'lang',
    'bg',
  );
  const picker = page.getByRole('combobox', { name: 'Език на сайта' });
  await picker.focus();
  await expect(picker).toBeFocused();
  await picker.press('ArrowDown');
  await expect(page.getByRole('combobox', { name: 'Site language' })).toHaveValue('en');
  await expect(page.getByRole('link', { name: 'Sign in to save this material' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Спомен от фабриката' })).toHaveAttribute(
    'lang',
    'bg',
  );
  await expect(page.getByRole('link', { name: 'Архив', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/materials\/stara-fabrika\?locale=de$/);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBeLessThanOrEqual(360);

  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Site language' })).toHaveValue('en');
  await expect(page.getByRole('heading', { name: 'Спомен от фабриката' })).toBeVisible();
});

test('restores the account language and saves a new choice with the unsaved draft in place', async ({
  page,
}) => {
  const state = await mockApi(page);
  state.preferences = { interfaceLocale: 'en', readingLocale: 'de' };
  state.created = true;
  await login(page);
  await expect(page.getByRole('heading', { name: 'My account' })).toBeVisible();

  await page.goto('/account/materials');
  const expectedDate = await page.evaluate(
    (timestamp) =>
      new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(
        new Date(timestamp),
      ),
    state.detail.updatedAtUtc,
  );
  await expect(page.locator('time')).toContainText(expectedDate);

  await page.goto(`/account/materials/${id}?locale=de`);
  await page.getByRole('button', { name: 'Add paragraph' }).click();
  await page.getByLabel('Block text 1').fill('Незаписан абзац');
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' && response.url().endsWith('/me/locale-preferences'),
  );
  await page.getByRole('combobox', { name: 'Site language' }).selectOption('bg');
  expect((await saved).ok()).toBe(true);
  await expect(page.getByLabel('Текст на блок 1')).toHaveValue('Незаписан абзац');
  await expect(page).toHaveURL(new RegExp(`/account/materials/${id}\\?locale=de$`));
  expect(state.preferences).toEqual({ interfaceLocale: 'bg', readingLocale: 'de' });
});

test('protects author routes and resumes a saved block draft after reloading', async ({ page }) => {
  await mockApi(page);
  await page.goto('/account/materials');
  await expect(page).toHaveURL(/\/login\?returnTo=%2Faccount%2Fmaterials$/);
  await login(page);
  await page.getByRole('link', { name: 'Моите материали' }).click();
  await expect(page.getByText('Все още нямаш материали', { exact: false })).toBeVisible();
  await page.getByRole('link', { name: 'Нов материал' }).click();
  await page.getByLabel('Заглавие', { exact: true }).fill('Спомен от фабриката');
  await page.getByRole('button', { name: 'Създай чернова' }).click();
  await expect(page).toHaveURL(new RegExp(`/account/materials/${id}$`));
  await page.getByRole('button', { name: 'Добави абзац' }).click();
  const block = page.getByLabel('Текст на блок 1');
  await block.fill('Текстът се пази на сървъра.');
  await page.getByLabel('Избери от Категории').selectOption({ label: 'Индустрия' });
  await page.getByLabel('Избери от Теми').selectOption({ label: 'Фабрики' });
  await page.getByLabel('Избери от Източници').selectOption({ label: 'Личен архив' });
  await page.getByLabel('Имам право на публично показване').check();
  await page.getByLabel('Основание за правата').fill('Личен авторски разказ.');
  await page.getByRole('button', { name: 'Запази чернова' }).click();
  await expect(page.getByText('Черновата е запазена.')).toBeVisible();
  await page.reload();
  await expect(block).toHaveValue('Текстът се пази на сървъра.');
  await page.getByRole('button', { name: 'Изпрати за преглед' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'Посочи дали разрешаваш публикуване в YouTube.',
  );
  await page.getByRole('radio', { name: /Разрешавам редакцията да използва материала/ }).check();
  await page.getByRole('button', { name: 'Изпрати за преглед' }).click();
  await expect(page.getByText('Материалът е изпратен за редакционен преглед.')).toBeVisible();
  await expect(block).not.toBeEditable();
});

test('retains local text during a version conflict and shows the latest correction', async ({
  page,
}) => {
  const state = await mockApi(page);
  await login(page);
  await page.goto(`/account/materials/${id}`);
  const title = page.getByLabel('Заглавие', { exact: true });
  await title.fill('Моята локална редакция');
  state.detail.version += 1;
  state.detail.workingStatus = 'ChangesRequested';
  state.detail.correctionNote = 'Уточни името на фабриката.';
  await page.getByRole('button', { name: 'Запази чернова' }).click();
  await expect(page.getByRole('alert')).toContainText('Твоите промени остават на екрана');
  await expect(title).toHaveValue('Моята локална редакция');
  await page.getByRole('button', { name: 'Зареди актуалната версия' }).click();
  await expect(page.getByText('Уточни името на фабриката.')).toBeVisible();
  await expect(title).toHaveValue('Спомен от фабриката');
});

test('saves from a public page and removes a bookmark on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  await login(page);
  await page.goto('/account/saved');
  await expect(page.getByText('Няма запазени материали.', { exact: false })).toBeVisible();
  await page.goto('/materials/stara-fabrika');
  await page.getByRole('button', { name: 'Запази материала' }).click();
  await expect(page.getByText('Добавен в запазените материали.')).toBeVisible();
  await page.getByRole('link', { name: 'Запазени материали' }).click();
  await expect(page.getByRole('link', { name: 'Спомен от фабриката' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Премахни Спомен от фабриката' }).click();
  await expect(page.getByText('Няма запазени материали.', { exact: false })).toBeVisible();
});

test('opens the private deletion preview on mobile and retries in the selected interface language', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await mockApi(page);
  let attempt = 0;
  await page.route('**/api/v1/auth/me/account-deletion-preview', (route) => {
    expect(route.request().headers()['authorization']).toMatch(/^Bearer \S+$/);
    attempt += 1;
    return respond(
      route,
      attempt === 1 ? 503 : 200,
      attempt === 1
        ? { code: 'unavailable' }
        : {
            retainedMaterials: 3,
            materialDrafts: 2,
            retainedTranslations: 5,
            translationDrafts: 1,
          },
    );
  });
  await page.goto('/account/privacy');
  await expect(page).toHaveURL(/\/login\?returnTo=%2Faccount%2Fprivacy$/);
  expect(attempt).toBe(0);
  await login(page);
  const accountPrivacy = page
    .locator('nav.account-links')
    .getByRole('link', { name: 'Поверителност' });
  await accountPrivacy.press('Enter');
  await expect(page).toHaveURL(/\/account\/privacy$/);
  await expect(page.getByRole('alert')).toContainText('Обхватът временно не може да се зареди.');
  await page.getByRole('button', { name: 'Опитай отново' }).press('Enter');
  await expect(page.locator('dd')).toHaveText(['3', '2', '5', '1']);
  await expect(page.getByText('Като автор ще се вижда', { exact: false })).toBeVisible();
  await page.getByRole('combobox', { name: 'Език на сайта' }).selectOption('en');
  await expect(page.getByRole('heading', { name: 'Account privacy' })).toBeVisible();
  await expect(page.getByText('Current published translations')).toBeVisible();
  expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBeLessThanOrEqual(360);
});

test('confirms account deletion with the current password and ends the local session', async ({
  page,
}) => {
  await mockApi(page);
  const reference = '019a9451-2b60-7000-8000-000000000650';
  let submissions = 0;
  await page.route('**/api/v1/auth/me/account-deletion-preview', (route) =>
    respond(route, 200, {
      retainedMaterials: 1,
      materialDrafts: 0,
      retainedTranslations: 0,
      translationDrafts: 0,
    }),
  );
  await page.route('**/api/v1/auth/me/account-deletion', (route) => {
    expect(route.request().headers()['authorization']).toMatch(/^Bearer \S+$/);
    submissions += 1;
    return respond(
      route,
      submissions === 1 ? 422 : 200,
      submissions === 1
        ? { code: 'account_deletion_password_invalid' }
        : { reference, filesPending: true },
    );
  });
  await login(page);
  await page.locator('nav.account-links').getByRole('link', { name: 'Поверителност' }).click();
  const open = page.getByRole('button', { name: 'Изтриване на профила' });
  await open.click();
  const password = page.getByLabel('Текуща парола');
  await password.fill('unsent-test-password');
  await page.getByRole('button', { name: 'Отказ', exact: true }).click();
  expect(submissions).toBe(0);
  await open.click();
  await expect(password).toHaveValue('');
  await password.fill('test-password');
  const submit = page.getByRole('button', { name: 'Изтрий профила ми' });
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('Проверката на самоличността не успя.');
  await expect(password).toHaveValue('');
  await password.fill('test-password');
  await submit.click();
  await expect(page.getByText('Профилът ти е изтрит.')).toBeVisible();
  await expect(page.getByText(reference)).toBeVisible();
  await expect(page.getByText('Почистването на неизползваните файлове продължава.')).toBeVisible();
  await page.goto('/account');
  await expect(page).toHaveURL(/\/login\?returnTo=%2Faccount$/);
});
