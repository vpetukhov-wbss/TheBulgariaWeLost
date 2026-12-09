import { expect, test } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import type { CreateTranslationProposalRequest } from '../src/app/api/generated/models/create-translation-proposal-request';
import type { TranslationProposalDetail } from '../src/app/api/generated/models/translation-proposal-detail';

const materialId = '019a9451-2b60-7000-8000-000000000608';
const proposalId = '019a9451-2b60-7000-8000-000000000609';
const accountId = '019a9451-2b60-7000-8000-000000000610';
const slug = 'arhivna-istoria';
const address = '/materials/' + slug;
const authorMaterials = '/api/v1/author/materials';
const authorTranslation = '/api/v1/author/translation-proposals/' + proposalId;
const editorialQueue = '/api/admin/v1/translation-proposals';
const editorial = editorialQueue + '/' + proposalId;
const original = {
  materialId,
  slug,
  locale: 'bg',
  revisionNumber: 2,
  content: { title: 'История от архива', body: 'Оригинален текст.' },
};
const material = {
  id: materialId,
  type: 'Story',
  language: 'bg',
  title: original.content.title,
  ...original,
  content: {
    ...original.content,
    rights: { publicDisplayAllowed: true, statement: 'Проверено' },
  },
};
const arabic = { title: 'قصة من الأرشيف', body: 'ذكريات من ستارا زاغورا.' };
const english = { title: 'A story from the archive', body: 'Memories from Stara Zagora.' };
const registry = {
  defaultInterfaceLocale: 'bg',
  interfaceLocales: ['bg', 'en'],
  storyLocales: [
    { code: 'bg', nativeName: 'Български', direction: 'ltr' },
    { code: 'en', nativeName: 'English', direction: 'ltr' },
    { code: 'de', nativeName: 'Deutsch', direction: 'ltr' },
    { code: 'ar', nativeName: 'العربية', direction: 'rtl' },
    { code: 'he', nativeName: 'עברית', direction: 'rtl' },
  ],
};

function json(route: Route, value: unknown, status = 200, etag?: string) {
  return route.fulfill({ json: value, status, ...(etag ? { headers: { etag } } : {}) });
}

async function setup(page: Page, role: 'User' | 'Editor' = 'User') {
  const account = {
    id: accountId,
    email: 'translator@example.test',
    firstName: 'Мария',
    lastName: 'Димова',
    role,
    mfaEnabled: false,
  };
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/v1/locales') return json(route, registry);
    if (pathname === '/api/v1/auth/email/login') {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
      return json(route, {
        token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ id: accountId, role, exp })}.test-signature`,
        refreshToken: 'test-refresh',
        tokenExpires: exp * 1000,
        user: account,
      });
    }
    if (pathname === '/api/v1/auth/me/locale-preferences')
      return json(route, { interfaceLocale: 'bg', readingLocale: null });
    if (pathname === '/api/v1/auth/me') return json(route, account);
    if (pathname === '/api/admin/v1/me') {
      return json(route, {
        id: accountId,
        role,
        displayName: 'Мария Димова',
        permissions: ['BackOffice.Access', 'Editorial.Manage'],
      });
    }
    if (pathname === '/api/v1/archive/search') {
      const language = new URL(route.request().url()).searchParams.get('language');
      const result =
        language === 'ar'
          ? { ...material, language, title: arabic.title, canonicalPath: address + '/ar' }
          : material;
      return json(route, { items: [result] });
    }
    if (pathname === '/api/v1' + address) return json(route, material);
    return json(route, { code: 'not_found' }, 404);
  });
  return account;
}

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Имейл').fill(email);
  await page.getByLabel('Парола').fill(`translation-test-${Date.now()}`);
  await page.getByRole('button', { name: 'Влез' }).click();
  await expect(page).toHaveURL(/\/account$/);
}

test('published language links work with keyboard, mobile RTL and independent reading preference', async ({
  page,
}) => {
  await setup(page);
  let available = ['ar', 'en'];
  await page.route('**/api/v1' + address + '/translations**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith('/translations')) return json(route, { locales: available });
    const locale = pathname.split('/').at(-1) ?? '';
    if (!available.includes(locale)) return json(route, { code: 'translation_not_found' }, 404);
    return json(route, {
      materialId,
      slug,
      locale,
      revisionNumber: 1,
      sourceRevisionNumber: 2,
      content: locale === 'ar' ? arabic : english,
    });
  });
  await page.goto(address);
  await expect(page.getByRole('heading', { name: original.content.title })).toHaveAttribute(
    'lang',
    'bg',
  );
  const badge = page.getByRole('link', { name: 'العربية' });
  await badge.press('Enter');
  await expect(badge).toHaveAttribute('aria-current', 'page');
  const heading = page.getByRole('heading', { name: arabic.title });
  await expect(heading).toHaveAttribute('lang', 'ar');
  await expect(heading).toHaveAttribute('dir', 'rtl');
  await expect(page.getByText(arabic.body).locator('..')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('lang', 'bg');
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute(
    'href',
    new RegExp(address + '/ar$'),
  );
  await expect(page.locator('link[hreflang="en"]')).toHaveAttribute(
    'href',
    new RegExp(address + '/en$'),
  );
  await expect(page.locator('link[hreflang="x-default"]')).toHaveAttribute(
    'href',
    new RegExp(address + '$'),
  );
  await page.getByRole('button', { name: 'Запомни езика за четене' }).click();
  await expect(page.getByText('Предпочитан език за четене', { exact: true })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(heading).toBeVisible();
  const menu = page.getByRole('combobox', { name: 'Език на историята', exact: true });
  await expect(menu).toHaveValue('ar');
  await menu.selectOption('en');
  await expect(page).toHaveURL(new RegExp(address + '/en$'));
  await expect(page.getByRole('heading', { name: english.title })).toHaveAttribute('dir', 'ltr');
  await menu.selectOption('');
  await expect(page).toHaveURL(new RegExp(address + '$'));
  await expect(page.getByRole('heading', { name: original.content.title })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: original.content.title })).toBeVisible();

  await page.goto('/archive');
  const filterButton = page.getByRole('button', { name: /Филтри/ });
  await filterButton.click();
  const filter = page.getByRole('combobox', { name: 'Език на историята' });
  await filter.selectOption('ar');
  await page.getByRole('button', { name: 'Търси', exact: true }).click();
  await expect(page).toHaveURL(/language=ar/);
  const result = page.getByRole('link', { name: arabic.title });
  await expect(result).toHaveAttribute('href', address + '/ar');
  await result.click();
  await expect(page).toHaveURL(new RegExp(address + '/ar$'));
  await expect(heading).toHaveAttribute('dir', 'rtl');
  await page.goBack();
  await expect(page).toHaveURL(/language=ar/);
  await filterButton.click();
  await expect(filter).toHaveValue('ar');
  await expect(page.locator('link[hreflang="ar"]')).toHaveCount(0);
  await page.goto('/archive');
  await page.getByRole('link', { name: original.content.title }).click();
  await expect(page).toHaveURL(new RegExp(address + '/ar$'));
  await expect(heading).toBeVisible();
  await page.getByLabel('Език на сайта').selectOption('en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(heading).toHaveAttribute('lang', 'ar');
  available = ['en'];
  await page.goto('/archive');
  await page.getByRole('link', { name: original.content.title }).click();
  await expect(page).toHaveURL(new RegExp(address + '$'));
  await expect(
    page.getByText('There is no published translation in العربية. Showing the original.'),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: original.content.title })).toHaveAttribute(
    'lang',
    'bg',
  );
});

test('authors keep per-language text while editing, saving and handling a draft conflict', async ({
  page,
}) => {
  const account = await setup(page);
  let stored: TranslationProposalDetail | undefined;
  let attempt = 0;
  const tag = () => `"translation-proposal-${proposalId}-v${stored?.version ?? 0}"`;
  await page.route('**/api/v1/author/**', (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === authorMaterials)
      return json(route, { items: [{ ...material, status: 'Published' }] });
    if (pathname.endsWith('/translation-source')) return json(route, { ...original, owned: true });
    if (pathname.endsWith('/translation-proposals') && request.method() === 'GET')
      return json(route, { items: stored ? [stored] : [] });
    if (pathname.endsWith('/translation-proposals') && request.method() === 'POST') {
      const draft = request.postDataJSON() as CreateTranslationProposalRequest;
      expect(draft.locale).toBe('ar');
      expect(draft.sourceRevisionNumber).toBe(2);
      stored = {
        ...draft,
        id: proposalId,
        materialId,
        contributorId: accountId,
        revisionNumber: 1,
        publicationVersion: 0,
        version: 1,
        status: 'Draft',
        updatedAtUtc: new Date().toISOString(),
      };
      return json(route, stored, 201, tag());
    }
    if (pathname === authorTranslation && request.method() === 'PUT') {
      attempt += 1;
      expect(request.headers()['if-match']).toBe(tag());
      return json(route, { code: 'translation_version_conflict' }, 412);
    }
    if (pathname === authorTranslation) return json(route, stored, 200, tag());
    if (pathname === authorTranslation + '/submissions' && stored) {
      expect(request.headers()['if-match']).toBe(tag());
      stored = { ...stored, status: 'Submitted', version: stored.version + 1 };
      return json(route, stored, 200, tag());
    }
    return route.fallback();
  });
  await login(page, account.email);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('link', { name: 'Моите материали', exact: true }).click();
  await page.getByRole('link', { name: 'Преводи', exact: true }).click();
  const originalPanel = page.locator('details');
  await expect(originalPanel).not.toHaveAttribute('open', '');
  await originalPanel.locator('summary').click();
  await expect(originalPanel).toContainText(original.content.body);
  const title = page.getByLabel('Заглавие', { exact: true });
  const add = async (code: string) => {
    await page.getByLabel('Избери език').selectOption(code);
    await page.getByRole('button', { name: 'Добави превод' }).click();
  };

  await add('ar');
  await expect(title).toHaveAttribute('lang', 'ar');
  await expect(title).toHaveAttribute('dir', 'rtl');
  await title.fill(arabic.title);
  await page.getByLabel('Основен текст').fill(arabic.body);
  await add('he');
  await expect(title).toHaveAttribute('dir', 'rtl');
  await expect(title).toHaveAttribute('lang', 'he');
  await title.fill('סיפור מהארכיון');
  const arabicTab = page.getByRole('button', { name: /العربية/ });
  await arabicTab.click();
  await expect(title).toHaveValue(arabic.title);
  await page.getByRole('button', { name: 'Запази чернова' }).click();
  await expect(page.getByText('Черновата е запазена.')).toBeVisible();
  await title.fill('نسخة من القصة');
  await page.getByRole('button', { name: 'Запази чернова' }).click();
  await expect(page.getByRole('alert')).toContainText('Незапазеният текст остава във формата.');
  await expect(title).toHaveValue('نسخة من القصة');
  await page.getByRole('button', { name: 'Зареди актуалната версия и замени черновата' }).click();
  await expect(title).toHaveValue(arabic.title);
  await page.getByRole('button', { name: 'Изпрати за преглед' }).click();
  await expect(arabicTab).toContainText('За преглед');
  await expect(title).toBeDisabled();
  await page.getByRole('button', { name: /עברית/ }).click();
  await expect(title).toHaveValue('סיפור מהארכיון');
  expect(attempt).toBe(1);
});

test('editors filter the queue, record corrections, approve against the latest original and withdraw', async ({
  page,
}) => {
  const account = await setup(page, 'Editor');
  let proposal: TranslationProposalDetail = {
    id: proposalId,
    locale: 'de',
    status: 'Submitted',
    updatedAtUtc: new Date().toISOString(),
    version: 2,
    materialId,
    contributorId: accountId,
    revisionNumber: 1,
    sourceRevisionNumber: 2,
    currentOriginalRevisionNumber: 3,
    publicationVersion: 0,
    content: { title: 'Eine Geschichte aus dem Archiv' },
  };
  const reviewed = {
    ...original,
    revisionNumber: 3,
    content: { title: 'Оригинал с уточнена дата' },
  };
  const tag = () => `"translation-proposal-${proposalId}-v${proposal.version}"`;
  const reason = 'Провери годината в оригинала.';
  await page.route('**' + editorialQueue + '**', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === editorialQueue) {
      const status = url.searchParams.get('status');
      const locale = url.searchParams.get('locale');
      const match = status === proposal.status && (!locale || locale === proposal.locale);
      return json(route, {
        items: match
          ? [{ id: proposalId, locale: 'de', status, title: original.content.title }]
          : [],
      });
    }
    if (url.pathname === editorial + '/comparison') {
      if (proposal.status === 'Published') expect(url.searchParams.get('view')).toBe('published');
      return json(
        route,
        { proposal, source: original, currentSource: reviewed, contributorName: 'Петър Иванов' },
        200,
        tag(),
      );
    }
    if (url.pathname === editorial + '/change-requests') {
      expect(request.headers()['if-match']).toBe(tag());
      expect(request.postDataJSON()).toEqual({ reason });
      proposal = {
        ...proposal,
        status: 'ChangesRequested',
        correctionNote: reason,
        version: proposal.version + 1,
      };
      return json(route, proposal, 200, tag());
    }
    if (url.pathname === editorial + '/publication') {
      expect(request.headers()['if-match']).toBe(tag());
      expect(request.postDataJSON()).toEqual({
        expectedPublicationVersion: 0,
        reviewedOriginalRevisionNumber: 3,
      });
      proposal = {
        ...proposal,
        status: 'Published',
        publicationVersion: 1,
        version: proposal.version + 1,
      };
      return json(route, proposal, 200, tag());
    }
    if (url.pathname === editorial + '/withdrawal') {
      expect(request.postDataJSON()).toEqual({ expectedPublicationVersion: 1, reason });
      proposal = { ...proposal, status: 'Withdrawn' };
      return route.fulfill({ status: 204 });
    }
    return route.fallback();
  });
  await login(page, account.email);
  await page.goto('/admin/translations');
  const filter = page.getByLabel('Език на превода');
  await filter.selectOption('en');
  await expect(page.getByText('Няма преводи с избраните филтри.')).toBeVisible();
  await filter.selectOption('de');
  await page.getByRole('link', { name: original.content.title }).click();
  await expect(page.getByText('Петър Иванов')).toBeVisible();
  await expect(page.getByText('Има по-нов публикуван оригинал (ревизия 3).')).toBeVisible();
  const approve = page.getByRole('button', { name: 'Одобри и публикувай' });
  await expect(approve).toBeDisabled();
  await page.getByRole('button', { name: 'Поискай корекция' }).click();
  const returnForChanges = page.getByRole('button', { name: 'Върни за корекция' });
  await expect(returnForChanges).toBeDisabled();
  await page.getByLabel('Причина за корекция').fill(reason);
  await returnForChanges.click();
  await expect(page.getByText('Преводът е върнат за корекция.')).toBeVisible();
  await page.getByRole('link', { name: 'Към преводите за преглед' }).click();
  await expect(filter).toHaveValue('de');
  await page.getByLabel('Статус').selectOption('ChangesRequested');
  await expect(page.getByRole('link', { name: original.content.title })).toBeVisible();
  const { correctionNote: _resolved, ...resubmitted } = proposal;
  proposal = { ...resubmitted, status: 'Submitted', version: proposal.version + 1 };
  await page.getByLabel('Статус').selectOption('Submitted');
  await page.getByRole('link', { name: original.content.title }).click();
  await page.getByRole('button', { name: 'Покажи текущия публикуван оригинал' }).click();
  await expect(page.getByRole('heading', { name: reviewed.content.title })).toBeVisible();
  await approve.click();
  await expect(page).toHaveURL(/view=published/);
  await page.getByRole('button', { name: 'Свали езиковата версия' }).click();
  await page.getByLabel('Причина за сваляне').fill(reason);
  await page.getByRole('button', { name: 'Потвърди свалянето' }).click();
  await expect(page.getByRole('heading', { name: 'Преводи за преглед' })).toBeVisible();
  await expect(page.getByText('Езиковата версия е свалена.')).toBeVisible();
  expect(proposal.status).toBe('Withdrawn');
});
