import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, request as createRequest, test } from '@playwright/test';
import type { APIRequestContext, APIResponse, Page, Response } from '@playwright/test';
import type { AccountDeletionReceipt } from '../src/app/api/generated/models/account-deletion-receipt';
import type { AdDailyMetric } from '../src/app/api/generated/models/ad-daily-metric';
import type { AdPlacementResult } from '../src/app/api/generated/models/ad-placement-result';
import type { AdminUserDetail } from '../src/app/api/generated/models/admin-user-detail';
import type { ArchiveSearchPage } from '../src/app/api/generated/models/archive-search-page';
import type { AuditEventPage } from '../src/app/api/generated/models/audit-event-page';
import type { CatalogDetail } from '../src/app/api/generated/models/catalog-detail';
import type { LoginResponse } from '../src/app/api/generated/models/login-response';
import type { MaterialDetail } from '../src/app/api/generated/models/material-detail';
import type { MediaAsset } from '../src/app/api/generated/models/media-asset';
import type { MediaReadGrant } from '../src/app/api/generated/models/media-read-grant';
import type { ModerationCasePage } from '../src/app/api/generated/models/moderation-case-page';
import type { ModerationReportPage } from '../src/app/api/generated/models/moderation-report-page';
import type { PublicMaterial } from '../src/app/api/generated/models/public-material';
import type { PublicTranslation } from '../src/app/api/generated/models/public-translation';
import type { TranslationProposalDetail } from '../src/app/api/generated/models/translation-proposal-detail';
import type { RebuildSearchResult } from '../src/app/api/generated/models/rebuild-search-result';
import type { StorageHealth } from '../src/app/api/generated/models/storage-health';
import type { StorageLocationPage } from '../src/app/api/generated/models/storage-location-page';
import type { UploadSession } from '../src/app/api/generated/models/upload-session';

const runFile = promisify(execFile);
const restoreDirectory = process.env['STAGING_RESTORE_DIRECTORY'];
const auth = '/api/v1/auth';
const backOffice = '/api/admin/v1';
const contributions = '/api/v1/author/materials';
const placement = '/api/v1/ads/placement?placement=Home';
const episodeTitle = 'Приемателен епизод за читалището';
const transcript = 'Синтетична транскрипция за проверка на публичния архив.';
const rights = { publicDisplayAllowed: true, statement: 'Синтетични данни за приемане.' };
const creative = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGM0TjNmYGBgYmBgYGBgAAAJugDQaMsNCQAAAABJRU5ErkJggg==',
  'base64',
);

function authenticated(token?: string): Record<string, string> {
  return token ? { authorization: `Bearer ${token}` } : {};
}

async function check<T extends APIResponse | Response>(response: T, status: number): Promise<T> {
  const url = new URL(response.url());
  const trace = response.headers()['x-correlation-id'];
  expect(response.status(), `${url.pathname} (correlation ID: ${trace ?? 'unavailable'})`).toBe(
    status,
  );
  return response;
}

async function json<T>(response: APIResponse | Response, status: number): Promise<T> {
  await check(response, status);
  return (await response.json()) as T;
}

function api(client: APIRequestContext, token?: string) {
  const headers = authenticated(token);
  return {
    get: (path: string) => client.get(path, { headers, maxRedirects: 0 }),
    post: (path: string, data: object, extra: Record<string, string> = {}) =>
      client.post(path, { data, headers: { ...headers, ...extra }, maxRedirects: 0 }),
    patch: (path: string, data: object, etag: string) =>
      client.patch(path, { data, headers: { ...headers, 'if-match': etag }, maxRedirects: 0 }),
    put: (path: string, data: object, etag: string) =>
      client.put(path, { data, headers: { ...headers, 'if-match': etag }, maxRedirects: 0 }),
  };
}

async function checkAccessibility(page: Page) {
  const result = await new AxeBuilder({ page })
    .include('main')
    .withRules(['color-contrast', 'label', 'button-name', 'link-name', 'heading-order'])
    .analyze();
  expect(
    result.violations.map(({ id, nodes }) => ({
      id,
      nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
    })),
  ).toEqual([]);
}

async function checkPageBudget(page: Page, maximumBytes: number) {
  const bytes = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter(
        (entry): entry is PerformanceResourceTiming =>
          entry instanceof PerformanceResourceTiming &&
          /\.(?:js|css)$/.test(new URL(entry.name).pathname),
      )
      .reduce((total, entry) => total + entry.decodedBodySize, 0),
  );
  expect(bytes, 'Uncompressed JavaScript and CSS loaded over the wire').toBeGreaterThan(0);
  expect(bytes).toBeLessThanOrEqual(maximumBytes);
  console.log(
    `Page resources ${new URL(page.url()).pathname}: ${bytes} bytes, budget ${maximumBytes}`,
  );
}

async function login(page: Page, email: string, password: string): Promise<LoginResponse> {
  await page.goto('/login');
  await page.getByLabel('Имейл').fill(email);
  await page.getByLabel('Парола').fill(password);
  const response = page.waitForResponse(
    (result) =>
      new URL(result.url()).pathname === auth + '/email/login' &&
      result.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Влез' }).click();
  const loginResponse = await response;
  expect(loginResponse.status()).toBe(200);
  expect(loginResponse.headers()['x-ratelimit-limit']).toBe('12');
  await expect(page.getByRole('heading', { name: 'Моят профил' })).toBeVisible();
  return (await loginResponse.json()) as LoginResponse;
}

function totp(secret: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = Array.from(secret, (character) =>
    alphabet.indexOf(character).toString(2).padStart(5, '0'),
  ).join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function sendCreative(request: APIRequestContext, token: string, bytes: Buffer) {
  const admin = api(request, token);
  const upload = await json<UploadSession>(
    await admin.post('/api/v1/media/uploads', {
      purpose: 'advertisement-creative',
      length: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      rightsEvidence: rights.statement,
      alternativeText: 'Синтетична графика за тестов банер.',
    }),
    201,
  );
  expect(upload.uploadUrl.startsWith('/media/')).toBe(true);
  const response = await request.put(upload.uploadUrl, {
    data: bytes,
    headers: { ...authenticated(upload.grant), 'content-type': 'application/octet-stream' },
    maxRedirects: 0,
  });
  return { uploadId: upload.uploadId, response };
}

async function uploadCreative(request: APIRequestContext, token: string): Promise<string> {
  const admin = api(request, token);
  const { uploadId, response } = await sendCreative(request, token, creative);
  await check(response, 204);
  await expect
    .poll(
      async () => {
        const asset = await json<MediaAsset>(
          await admin.get('/api/v1/media/assets/' + uploadId),
          200,
        );
        return asset.processingStatus;
      },
      { timeout: 45_000 },
    )
    .toBe('Ready');
  return uploadId;
}

test('guest, author, editor and administrator can complete the staging archive flow', async ({
  browser,
  page: guestPage,
  request,
}) => {
  const password = process.env['SEED_PASSWORD'];
  if (!password) throw new Error('SEED_PASSWORD must match the disposable staging seed.');
  test.setTimeout(restoreDirectory ? 480_000 : 150_000);

  const guest = api(request);
  const contexts = await Promise.all(
    Array.from({ length: 4 }, () =>
      browser.newContext({ baseURL: 'https://localhost', ignoreHTTPSErrors: true }),
    ),
  );
  try {
    const [authorPage, editorPage, adminPage, storyOwnerPage] = await Promise.all(
      contexts.map((context) => context.newPage()),
    );
    const authorSession = await test.step('Guest and author boundaries', async () => {
      await guestPage.goto('/account/materials');
      await expect(guestPage).toHaveURL(/\/login\?returnTo=/);
      await check(await guest.get(contributions), 401);
      const session = await login(authorPage, 'user@example.test', password);
      expect(session.user.role).toBe('User');
      await authorPage.goto('/admin');
      await expect(authorPage.getByRole('heading', { name: 'Ограничен достъп' })).toBeVisible();
      await check(await api(request, session.token).get(backOffice + '/materials'), 403);
      return session;
    });
    const author = api(request, authorSession.token);
    const editorSession = await login(editorPage, 'editor@example.test', password);
    expect(editorSession.user.role).toBe('Editor');
    const editor = api(request, editorSession.token);

    const episode =
      await test.step('Author submission, editor corrections and publication', async () => {
        const catalog = backOffice + '/catalog';
        const create = async (kind: string, data: object) =>
          json<CatalogDetail>(await editor.post(`${catalog}/${kind}`, data), 201);
        const transition = async (entry: CatalogDetail, action: string) =>
          json<CatalogDetail>(
            await editor.post(`${catalog}/${entry.kind}/${entry.id}/transitions`, {
              action,
              expectedVersion: entry.version,
            }),
            200,
          );
        const category = await create('categories', {
          slug: 'staging-category',
          name: 'Тестова категория',
          isVisible: true,
        });
        const topic = await create('topics', { slug: 'staging-topic', name: 'Тестова тема' });
        const source = await create('sources', {
          slug: 'staging-source',
          title: 'Синтетичен архивен източник',
          sourceType: 'Тестов документ',
          url: 'https://example.test/record',
          rights,
          verification: { status: 'Verified', note: 'Синтетичен пример.' },
        });
        await transition(category, 'Approve');
        await transition(await transition(topic, 'Propose'), 'Publish');

        const created = await author.post(contributions, {
          type: 'Episode',
          title: episodeTitle,
          language: 'bg',
        });
        const draft = await json<MaterialDetail>(created, 201);
        const authorPath = contributions + '/' + draft.id;
        const publicPath = '/api/v1/materials/' + draft.slug;
        const submit = async (expectedVersion: number) =>
          json<MaterialDetail>(
            await author.post(authorPath + '/submissions', {
              expectedVersion,
              youtubePublicationAllowed: true,
            }),
            200,
          );
        const review = async (action: string, expectedVersion: number, reason?: string) =>
          json<MaterialDetail>(
            await editor.post(`${backOffice}/materials/${draft.id}/transitions`, {
              action,
              expectedVersion,
              reason,
            }),
            200,
          );

        await check(await guest.get(publicPath), 404);
        const draftHtml = await check(await guest.get('/materials/' + draft.slug), 200);
        expect(await draftHtml.text()).toContain('content="noindex,follow"');
        expect(await draftHtml.text()).not.toContain(episodeTitle);
        const sitemap = await check(await guest.get('/sitemap.xml'), 200);
        expect(await sitemap.text()).not.toContain('/materials/' + draft.slug + '</loc>');
        await check(await editor.get(authorPath), 404);
        const content = {
          summary: 'Епизод за приемателна проверка на публикуването.',
          blocks: [{ id: randomUUID(), type: 'Paragraph', text: 'Текст за приемане.' }],
          provenance: 'Създаден за приемателен тест.',
          categoryIds: [category.id],
          topicIds: [topic.id],
          sourceIds: [source.id],
          rights,
          episode: { transcript },
        };
        const updated = await json<MaterialDetail>(
          await author.patch(authorPath, content, created.headers()['etag']),
          200,
        );
        await authorPage.goto('/account/materials/' + draft.id);
        await expect(authorPage.getByRole('heading', { name: episodeTitle })).toBeVisible();
        const submitted = await submit(updated.version);
        await editorPage.goto('/admin/materials');
        await expect(editorPage.getByRole('link', { name: episodeTitle })).toBeVisible();
        const reviewing = await review('StartReview', submitted.version);
        const reason = 'Добави подробност към резюмето.';
        await review('RequestChanges', reviewing.version, reason);
        const correction = await author.get(authorPath);
        expect((await json<MaterialDetail>(correction, 200)).correctionNote).toBe(reason);
        const revised = await json<MaterialDetail>(
          await author.patch(
            authorPath,
            { summary: content.summary + ' Резюмето е уточнено.' },
            correction.headers()['etag'],
          ),
          200,
        );
        const resubmitted = await submit(revised.version);
        const finalReview = await review('StartReview', resubmitted.version);
        return review('Publish', finalReview.version);
      });

    await test.step('Guest finds the published episode and its source', async () => {
      const q = encodeURIComponent('читалището');
      await expect
        .poll(
          async () => {
            const results = await json<ArchiveSearchPage>(
              await guest.get('/api/v1/archive/search?q=' + q),
              200,
            );
            return results.items.some(({ id }) => id === episode.id);
          },
          { timeout: 45_000 },
        )
        .toBe(true);
      await guestPage.goto('/archive?q=' + q);
      await guestPage.getByRole('link', { name: episodeTitle }).click();
      await expect(guestPage.getByRole('heading', { name: episodeTitle })).toBeVisible();
      await expect(guestPage.getByText(transcript)).toBeVisible();
      await expect(
        guestPage.getByRole('link', { name: 'Синтетичен архивен източник' }),
      ).toBeVisible();
    });

    await test.step('HTTPS redirect, canonical metadata and sitemap reflect the released episode', async () => {
      const path = '/materials/' + episode.slug;
      const canonical = 'https://localhost' + path;
      const redirect = await check(await guest.get('http://localhost' + path), 308);
      expect(redirect.headers()['location']).toBe(canonical);
      const html = await check(await guest.get(path), 200);
      const source = await html.text();
      expect(source).toContain(`<link rel="canonical" href="${canonical}">`);
      expect(source).toContain(episodeTitle);
      expect(source).not.toContain('content="noindex,follow"');
      const sitemap = await check(await guest.get('/sitemap.xml'), 200);
      expect(sitemap.headers()['content-type']).toContain('application/xml');
      expect(await sitemap.text()).toContain(`<loc>${canonical}</loc>`);
      const shareImage = await check(await guest.get('/assets/episode-share.png'), 200);
      expect(shareImage.headers()['content-type']).toContain('image/png');
      expect((await shareImage.body()).length).toBeLessThanOrEqual(250_000);
    });

    await test.step('Guest can skip navigation and reach archive filters on a narrow screen', async () => {
      await guestPage.setViewportSize({ width: 360, height: 780 });
      await guestPage.goto('/archive');
      await expect(guestPage.getByRole('link', { name: episodeTitle })).toBeVisible();
      await guestPage.keyboard.press('Tab');
      const skip = guestPage.getByRole('link', { name: 'Към основното съдържание' });
      await expect(skip).toBeFocused();
      await guestPage.keyboard.press('Enter');
      await expect(guestPage.getByRole('main')).toBeFocused();
      await guestPage.keyboard.press('Tab');
      await expect(guestPage.getByRole('link', { name: 'Всички материали' })).toBeFocused();
      await expect(guestPage.getByRole('searchbox', { name: 'Търси в архива' })).toBeVisible();
      expect(
        await guestPage.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(360);
      await checkAccessibility(guestPage);
      await checkPageBudget(guestPage, 1_200_000);
    });

    const adminSession =
      await test.step('Administrator enrolls in MFA before opening protected pages', async () => {
        const session = await login(adminPage, 'admin@example.test', password);
        expect(session.user.role).toBe('Administrator');
        const admin = api(request, session.token);
        await check(await admin.get(backOffice + '/audit-events'), 403);
        await check(await editor.get(backOffice + '/storage-locations'), 403);
        await adminPage.goto('/admin');
        await expect(adminPage).toHaveURL(/\/mfa\?returnTo=%2Fadmin$/);
        await adminPage.getByLabel('Текуща парола').fill(password);
        const enrollment = adminPage.waitForResponse(
          (response) => new URL(response.url()).pathname === auth + '/mfa/enrollment',
        );
        await adminPage.getByRole('button', { name: 'Започни настройката' }).click();
        const result = await enrollment;
        expect(result.status()).toBe(200);
        const { secret } = (await result.json()) as { secret: string };
        await adminPage.getByLabel('Шестцифрен код').fill(totp(secret));
        await adminPage.getByRole('button', { name: 'Активирай MFA' }).click();
        await adminPage.getByRole('button', { name: 'Запазих кодовете' }).click();
        await expect(adminPage.getByRole('heading', { name: 'Работен панел' })).toBeVisible();
        return session;
      });
    const admin = api(request, adminSession.token);

    await test.step('Media API rejects an unsupported file before it becomes readable', async () => {
      const wrongFormat = Buffer.from('Synthetic plain text fixture');
      const { uploadId, response } = await sendCreative(request, adminSession.token, wrongFormat);
      const problem = await json<{ code: string }>(response, 415);
      expect(problem.code).toBe('unsupported_media_format');
      await check(await admin.get('/api/v1/media/assets/' + uploadId), 404);
    });

    const archivedAsset = await test.step('Verify SFTP and public advertising', async () => {
      const storage = backOffice + '/storage-locations';
      const locations = await json<StorageLocationPage>(
        await admin.get(storage + '?status=ActiveForNewWrites'),
        200,
      );
      expect(locations.items).toHaveLength(1);
      const [location] = locations.items;
      const health = await json<StorageHealth>(
        await admin.post(
          `${storage}/${location.id}/connection-checks`,
          {
            expectedVersion: location.version,
          },
          { 'idempotency-key': randomUUID() },
        ),
        200,
      );
      expect(health.status).toBe('Healthy');

      const mediaAssetId = await uploadCreative(request, adminSession.token);
      const advertiser = await json<{ id: string }>(
        await admin.post(backOffice + '/advertisers', {
          name: 'Тестов рекламодател',
          contact: 'sponsor@example.test',
          active: true,
        }),
        201,
      );
      const adText = 'Тестов банер за архива';
      const now = Date.now();
      const campaign = await json<{ id: string; version: number }>(
        await admin.post(backOffice + '/ad-campaigns', {
          advertiserId: advertiser.id,
          name: 'Приемателна кампания',
          placement: 'Home',
          startsAtUtc: new Date(now - 60_000).toISOString(),
          endsAtUtc: new Date(now + 3_600_000).toISOString(),
          creative: {
            mediaAssetId,
            destinationUrl: 'https://example.test/sponsor',
            text: adText,
          },
        }),
        201,
      );
      const campaignPath = `${backOffice}/ad-campaigns/${campaign.id}`;
      const transition = async (action: string, expectedVersion: number) =>
        json<{ version: number }>(
          await admin.post(campaignPath + '/transitions', { action, expectedVersion }),
          200,
        );
      const submitted = await transition('SubmitForReview', campaign.version);
      expect((await json<AdPlacementResult>(await guest.get(placement), 200)).ad).toBeUndefined();
      const approved = await transition('Approve', submitted.version);
      const ad = (await json<AdPlacementResult>(await guest.get(placement), 200)).ad;
      expect(ad?.mediaAssetId).toBe(mediaAssetId);

      await guestPage.setViewportSize({ width: 1280, height: 720 });
      await guestPage.goto('/bulgaria');
      const banner = guestPage.getByRole('complementary', { name: 'Реклама' });
      await expect(banner.getByRole('link', { name: new RegExp(adText) })).toBeVisible();
      await banner.scrollIntoViewIfNeeded();
      await expect
        .poll(() => banner.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth))
        .toBeGreaterThan(0);
      const day = new Date().toISOString().slice(0, 10);
      await expect
        .poll(async () => {
          const metrics = await json<AdDailyMetric[]>(
            await admin.get(campaignPath + `/metrics?from=${day}&to=${day}`),
            200,
          );
          return metrics.find((row) => row.placement === 'Home')?.impressions ?? 0;
        })
        .toBeGreaterThan(0);

      await transition('Stop', approved.version);
      expect((await json<AdPlacementResult>(await guest.get(placement), 200)).ad).toBeUndefined();
      return mediaAssetId;
    });

    await test.step('Translations from separate author and contributor accounts', async () => {
      await verifyTranslations({
        request,
        guestPage,
        ownerPage: storyOwnerPage,
        contributorPage: authorPage,
        contributorToken: authorSession.token,
        editorPage,
        editorToken: editorSession.token,
        password,
        episode,
      });
    });

    await test.step('Sanction revokes the author session and appears in the protected audit', async () => {
      const account = `${backOffice}/users/${authorSession.user.id}`;
      const profile = await json<AdminUserDetail>(await admin.get(account), 200);
      await check(
        await admin.post(
          account + '/sanctions',
          {
            expectedVersion: profile.version,
            reason: 'Приемателна проверка на санкции.',
            expiresAtUtc: null,
          },
          { 'idempotency-key': randomUUID() },
        ),
        201,
      );
      await check(await author.get(auth + '/me'), 401);
      await check(await api(request, authorSession.refreshToken).post(auth + '/refresh', {}), 401);
      await check(await editor.get(backOffice + '/audit-events'), 403);
      const journal = backOffice + '/audit-events?targetId=' + authorSession.user.id;
      const audit = await json<AuditEventPage>(await admin.get(journal), 200);
      expect(audit.items.map(({ action }) => action)).toContain('AccountSanctionIssued');
    });
    if (restoreDirectory) {
      await test.step('Restore MongoDB and SFTP in an isolated stack and rebuild search', async () => {
        await verifyRestore(
          restoreDirectory,
          request,
          editorSession,
          adminSession.token,
          password,
          episode,
          archivedAsset,
        );
      });
    }
    await test.step('Administrator can read the dashboard at a narrow viewport', async () => {
      await adminPage.setViewportSize({ width: 360, height: 780 });
      // Playwright routing disables the HTTP cache for this cold-load measurement.
      await adminPage.route('**/*', (route) => route.continue());
      await adminPage.reload();
      await expect(adminPage.getByRole('link', { name: 'Чакат преглед' })).toBeVisible();
      await expect(adminPage.getByRole('button', { name: 'Обнови' })).toBeEnabled();
      expect(
        await adminPage.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(360);
      await checkAccessibility(adminPage);
      await checkPageBudget(adminPage, 1_300_000);
    });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

async function saveTranslationDraft(
  page: Page,
  locale: 'ar' | 'en',
  content: { title: string; body: string },
) {
  await page.getByLabel('Избери език').selectOption(locale);
  await page.getByRole('button', { name: 'Добави превод' }).click();
  await page.getByLabel('Заглавие', { exact: true }).fill(content.title);
  await page.getByLabel('Основен текст').fill(content.body);
  const saved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith('/translation-proposals') &&
      response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Запази чернова' }).click();
  const response = await saved;
  const proposal = await json<TranslationProposalDetail>(response, 201);
  await expect(page.getByText('Черновата е запазена.')).toBeVisible();
  return { proposal, etag: response.headers()['etag'] };
}

async function submitTranslation(page: Page) {
  await page.getByRole('button', { name: 'Изпрати за преглед' }).click();
  await expect(page.getByText('Преводът е изпратен за преглед.')).toBeVisible();
  await expect(page.getByLabel('Заглавие', { exact: true })).toBeDisabled();
}

async function verifyTranslations({
  request,
  guestPage,
  ownerPage,
  contributorPage,
  contributorToken,
  editorPage,
  editorToken,
  password,
  episode,
}: {
  request: APIRequestContext;
  guestPage: Page;
  ownerPage: Page;
  contributorPage: Page;
  contributorToken: string;
  editorPage: Page;
  editorToken: string;
  password: string;
  episode: MaterialDetail;
}) {
  const owner = await login(ownerPage, 'story-author@example.test', password);
  expect(owner.user.role).toBe('User');
  const guest = api(request);
  const contributor = api(request, contributorToken);
  const editor = api(request, editorToken);
  const { content: catalog } = await json<PublicMaterial>(
    await guest.get('/api/v1/materials/' + episode.slug),
    200,
  );
  const story = await publishStory(
    request,
    owner.token,
    editorToken,
    'История от езиковото приемане',
    {
      categoryIds: catalog.categoryIds,
      topicIds: catalog.topicIds,
      sourceIds: catalog.sourceIds,
    },
  );
  const path = '/materials/' + story.slug;
  const publicApi = '/api/v1' + path;
  const composer = '/account/materials/' + story.id + '/translations';
  const editorial = '/admin/translations/';
  const english = { title: 'A story across languages', body: 'A synthetic story for acceptance.' };
  const arabic = { title: 'قصة بلغات متعددة', body: 'نص لاختبار النسخة العربية.' };

  await test.step('The author submits an English translation for editorial approval', async () => {
    await ownerPage.goto(composer);
    const { proposal: ownerProposal } = await saveTranslationDraft(ownerPage, 'en', english);
    await submitTranslation(ownerPage);
    await editorPage.goto(editorial + ownerProposal.id);
    await editorPage.getByRole('button', { name: 'Одобри и публикувай' }).click();
    await expect(
      editorPage.getByText('Езиковата версия е публикувана.', { exact: true }),
    ).toBeVisible();
  });

  const approved =
    await test.step('The contributor reloads a draft, resolves a conflict and resubmits after correction', async () => {
      await guestPage.goto(path);
      await guestPage.getByRole('link', { name: 'Предложи превод' }).click();
      await expect(guestPage).toHaveURL(/\/login\?returnTo=/);
      await contributorPage.goto(path);
      await contributorPage.getByRole('link', { name: 'Предложи превод' }).click();
      await expect(contributorPage).toHaveURL(new RegExp(composer + '$'));
      await expect(
        contributorPage.getByRole('link', { name: 'Оригинал', exact: true }),
      ).toHaveAttribute('href', path);
      await check(await contributor.get(backOffice + '/translation-proposals'), 403);

      const initial = { ...arabic, title: 'مسودة القصة' };
      const { proposal, etag } = await saveTranslationDraft(contributorPage, 'ar', initial);
      const proposalPath = '/api/v1/author/translation-proposals/' + proposal.id;
      await check(await api(request, owner.token).get(proposalPath), 404);
      await check(await guest.get(publicApi + '/translations/ar'), 404);
      await contributorPage.reload();
      const title = contributorPage.getByLabel('Заглавие', { exact: true });
      await expect(title).toHaveValue(initial.title);
      const concurrentTitle = 'مسودة محفوظة';
      await check(
        await contributor.put(
          proposalPath,
          { content: { ...initial, title: concurrentTitle } },
          etag,
        ),
        200,
      );
      await title.fill('نص محلي غير محفوظ');
      await contributorPage.getByRole('button', { name: 'Запази чернова' }).click();
      await expect(contributorPage.getByRole('alert')).toContainText(
        'Незапазеният текст остава във формата.',
      );
      await expect(title).toHaveValue('نص محلي غير محفوظ');
      await contributorPage
        .getByRole('button', { name: 'Зареди актуалната версия и замени черновата' })
        .click();
      await expect(title).toHaveValue(concurrentTitle);
      await submitTranslation(contributorPage);

      const note = 'Използвай окончателното заглавие в арабската версия.';
      await editorPage.goto(editorial + proposal.id);
      await editorPage.getByRole('button', { name: 'Поискай корекция' }).click();
      await editorPage.getByLabel('Причина за корекция').fill(note);
      await editorPage.getByRole('button', { name: 'Върни за корекция' }).click();
      await expect(
        editorPage.getByText('Преводът е върнат за корекция.', { exact: true }),
      ).toBeVisible();
      await contributorPage.reload();
      await expect(contributorPage.getByText(note, { exact: true })).toBeVisible();
      await title.fill(arabic.title);
      await contributorPage.getByRole('button', { name: 'Запази чернова' }).click();
      await expect(contributorPage.getByText('Черновата е запазена.')).toBeVisible();
      await submitTranslation(contributorPage);
      await editorPage.reload();
      await expect(editorPage.getByRole('heading', { name: arabic.title })).toBeVisible();
      await editorPage.getByRole('button', { name: 'Одобри и публикувай' }).click();
      await expect(
        editorPage.getByText('Езиковата версия е публикувана.', { exact: true }),
      ).toBeVisible();
      const translation = await json<PublicTranslation>(
        await guest.get(publicApi + '/translations/ar'),
        200,
      );
      expect(translation.content).toMatchObject(arabic);
      return { proposalId: proposal.id, revisionNumber: translation.revisionNumber };
    });

  const reportPath =
    await test.step('Guests switch languages at 360 px and report the published Arabic edition', async () => {
      await guestPage.setViewportSize({ width: 360, height: 780 });
      await guestPage.goto(path);
      const original = guestPage.getByRole('heading', { name: story.content.title, exact: true });
      const edition = guestPage.getByRole('heading', { name: arabic.title, exact: true });
      await expect(original).toHaveAttribute('lang', 'bg');
      const selector = guestPage.getByRole('combobox', { name: 'Език на историята' });
      await selector.selectOption('en');
      await expect(guestPage.getByRole('heading', { name: english.title })).toHaveAttribute(
        'lang',
        'en',
      );
      await guestPage.goBack();
      await expect(original).toBeVisible();
      await expect(guestPage).toHaveURL(new RegExp(path + '$'));
      await guestPage.goto(path + '/ar');
      await expect(edition).toHaveAttribute('dir', 'rtl');
      await expect(edition).toHaveAttribute('lang', 'ar');
      await expect(guestPage.locator('html')).toHaveAttribute('lang', 'bg');
      expect(
        await guestPage.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(360);
      await guestPage.getByLabel('Език на сайта').selectOption('en');
      await expect(guestPage.locator('html')).toHaveAttribute('lang', 'en');
      await expect(edition).toHaveAttribute('lang', 'ar');
      await guestPage.goto(path + '/de');
      await expect(
        guestPage.getByText('There is no published translation in Deutsch. Showing the original.'),
      ).toBeVisible();
      await expect(original).toBeVisible();
      await guestPage.getByLabel('Site language').selectOption('bg');
      await expect(guestPage.locator('html')).toHaveAttribute('lang', 'bg');
      await guestPage.goto(path + '/ar');
      await expect(edition).toBeVisible();

      const description = 'Синтетичен сигнал за лични данни в арабския превод.';
      await guestPage.getByRole('button', { name: 'Подай сигнал' }).click();
      await expect(
        guestPage.getByRole('group', { name: 'Сигнал за превода на العربية' }),
      ).toBeVisible();
      await guestPage.getByLabel('Причина за сигнала').selectOption('Privacy');
      await guestPage.getByLabel('Описание (по желание)').fill(description);
      await guestPage.getByRole('button', { name: 'Изпрати сигнала' }).click();
      await expect(guestPage.getByText('Сигналът е приет за редакторски преглед.')).toBeVisible();
      const cases = await json<ModerationCasePage>(
        await editor.get(backOffice + '/moderation-cases'),
        200,
      );
      const moderationCase = cases.items.find(({ targetId }) => targetId === story.id);
      expect(moderationCase).toMatchObject({ priority: 'High', reportCount: 1 });
      if (!moderationCase) throw new Error('The translation report did not reach moderation.');
      await editorPage.goto('/admin/moderation/' + moderationCase.id);
      await expect(
        editorPage.getByText(`Превод на العربية · Ревизия №${approved.revisionNumber}`),
      ).toBeVisible();
      await expect(editorPage.getByText(description)).toBeVisible();
      return backOffice + '/moderation-cases/' + moderationCase.id + '/reports';
    });

  await test.step('Deleting the author keeps the editions and withdrawing Arabic affects only that edition', async () => {
    await ownerPage.goto('/account/privacy');
    await ownerPage.getByRole('button', { name: 'Изтриване на профила' }).click();
    await ownerPage.getByLabel('Текуща парола').fill(password);
    await ownerPage.getByRole('button', { name: 'Изтрий профила ми' }).click();
    await expect(ownerPage.getByText('Профилът ти е изтрит.')).toBeVisible();
    await check(await api(request, owner.token).get(auth + '/me'), 401);
    for (const [suffix, title] of [
      ['', story.content.title],
      ['/en', english.title],
      ['/ar', arabic.title],
    ]) {
      await guestPage.goto(path + suffix);
      await expect(guestPage.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(guestPage.getByText('Без автор', { exact: true })).toBeVisible();
    }

    await editorPage.goto(editorial + approved.proposalId + '?view=published');
    await editorPage.getByRole('button', { name: 'Свали езиковата версия' }).click();
    await editorPage
      .getByLabel('Причина за сваляне')
      .fill('Синтетична проверка на сваляне на превод.');
    await editorPage.getByRole('button', { name: 'Потвърди свалянето' }).click();
    await expect(
      editorPage.getByText('Езиковата версия е свалена.', { exact: true }),
    ).toBeVisible();
    await check(await guest.get(publicApi + '/translations/ar'), 404);
    await check(await guest.get(publicApi + '/translations/en'), 200);
    await guestPage.reload();
    await expect(
      guestPage.getByText('Няма публикуван превод на العربية. Показваме оригинала.'),
    ).toBeVisible();
    await expect(
      guestPage.getByRole('heading', { name: story.content.title, exact: true }),
    ).toBeVisible();
    const reports = await json<ModerationReportPage>(await editor.get(reportPath), 200);
    expect(reports.items).toMatchObject([
      {
        reasonCode: 'Privacy',
        translation: { locale: 'ar', revisionNumber: approved.revisionNumber },
      },
    ]);
  });
}

const restoreStoryTitle = 'Дневник от възстановяването';

async function publishStory(
  request: APIRequestContext,
  ownerToken: string,
  editorToken: string,
  title: string,
  catalog: Pick<PublicMaterial['content'], 'categoryIds' | 'topicIds' | 'sourceIds'>,
) {
  const author = api(request, ownerToken);
  const editor = api(request, editorToken);
  const created = await author.post(contributions, { language: 'bg', title, type: 'Story' });
  const story = await json<MaterialDetail>(created, 201);
  const ownPath = contributions + '/' + story.id;
  const revised = await json<MaterialDetail>(
    await author.patch(
      ownPath,
      {
        body: 'Синтетичен текст за приемателна проверка.',
        ...catalog,
        rights,
      },
      created.headers()['etag'],
    ),
    200,
  );
  const submitted = await json<MaterialDetail>(
    await author.post(ownPath + '/submissions', {
      expectedVersion: revised.version,
      youtubePublicationAllowed: false,
    }),
    200,
  );
  const transitions = backOffice + '/materials/' + story.id + '/transitions';
  const review = await json<MaterialDetail>(
    await editor.post(transitions, { action: 'StartReview', expectedVersion: submitted.version }),
    200,
  );
  await check(
    await editor.post(transitions, { action: 'Publish', expectedVersion: review.version }),
    200,
  );
  return json<PublicMaterial>(await api(request).get('/api/v1/materials/' + story.slug), 200);
}

async function publishRestoreStory(
  request: APIRequestContext,
  ownerToken: string,
  editorToken: string,
  episode: PublicMaterial,
) {
  const author = api(request, ownerToken);
  const admin = api(request, editorToken);
  const original = await publishStory(request, ownerToken, editorToken, restoreStoryTitle, {
    categoryIds: episode.content.categoryIds,
    topicIds: episode.content.topicIds,
    sourceIds: episode.content.sourceIds,
  });
  const privateDraft = await json<MaterialDetail>(
    await author.post(contributions, {
      language: 'bg',
      title: 'Чернова преди изтриването',
      type: 'Story',
    }),
    201,
  );
  const ownPath = contributions + '/' + original.id;
  const publicPath = '/api/v1/materials/' + original.slug;
  const variants = [
    { author, locale: 'en', title: 'The restore diary' },
    { author: admin, locale: 'de', title: 'Das Tagebuch der Wiederherstellung' },
  ] as const;
  const translations: { publication: PublicTranslation; proposalId: string }[] = [];
  for (const variant of variants) {
    const proposal = await variant.author.post(ownPath + '/translation-proposals', {
      locale: variant.locale,
      sourceRevisionNumber: original.revisionNumber,
      content: { title: variant.title, body: variant.title },
    });
    const createdTranslation = await json<TranslationProposalDetail>(proposal, 201);
    const proposalPath = '/api/v1/author/translation-proposals/' + createdTranslation.id;
    const pending = await check(
      await variant.author.post(
        proposalPath + '/submissions',
        {},
        { 'if-match': proposal.headers()['etag'] },
      ),
      200,
    );
    await check(
      await admin.post(
        backOffice + '/translation-proposals/' + createdTranslation.id + '/publication',
        { expectedPublicationVersion: 0, reviewedOriginalRevisionNumber: original.revisionNumber },
        { 'if-match': pending.headers()['etag'] },
      ),
      200,
    );
    translations.push({
      proposalId: createdTranslation.id,
      publication: await json<PublicTranslation>(
        await api(request).get(publicPath + '/translations/' + variant.locale),
        200,
      ),
    });
  }
  return { story: original, publicPath, translations, privateDraftId: privateDraft.id };
}

async function verifyRestore(
  directory: string,
  source: APIRequestContext,
  deleted: LoginResponse,
  token: string,
  password: string,
  episode: MaterialDetail,
  assetId: string,
) {
  const repository = resolve('../..');
  const configuration = process.env['STAGING_ENV_FILE'];
  if (!configuration) throw new Error('STAGING_ENV_FILE is required for the restore rehearsal.');
  const member = api(source, deleted.token);
  const existing = await json<PublicMaterial>(
    await api(source).get('/api/v1/materials/' + episode.slug),
    200,
  );
  const sample = await publishRestoreStory(source, deleted.token, token, existing);
  const origin = 'https://localhost';
  const canonicalPath = '/materials/' + sample.story.slug;
  const publicGuest = api(source);
  const originalHtml = await (await check(await publicGuest.get(canonicalPath), 200)).text();
  const englishHtml = await (await check(await publicGuest.get(canonicalPath + '/en'), 200)).text();
  expect(originalHtml).toContain(`<link rel="canonical" href="${origin}${canonicalPath}">`);
  expect(englishHtml).toContain(`<link rel="canonical" href="${origin}${canonicalPath}/en">`);
  expect(englishHtml).toContain(
    `<link rel="alternate" hreflang="bg" href="${origin}${canonicalPath}">`,
  );
  expect(originalHtml).toContain(
    `<link rel="alternate" hreflang="en" href="${origin}${canonicalPath}/en">`,
  );
  expect(englishHtml).toContain('The restore diary');
  const sitemap = await (await check(await publicGuest.get('/sitemap.xml'), 200)).text();
  expect(sitemap).toContain(`<loc>${origin}${canonicalPath}/en</loc>`);
  expect(sitemap).toContain(`<loc>${origin}${canonicalPath}/de</loc>`);
  expect(sitemap).not.toContain(`<loc>${origin}${canonicalPath}/ar</loc>`);
  const englishSearch = '/api/v1/archive/search?language=en&q=diaries';
  await expect
    .poll(
      async () => {
        const results = await json<ArchiveSearchPage>(await publicGuest.get(englishSearch), 200);
        return results.items.find(({ id }) => id === sample.story.id)?.canonicalPath;
      },
      { timeout: 30_000 },
    )
    .toBe(canonicalPath + '/en');
  const script = resolve(repository, 'scripts/staging-restore.sh');
  const args = [resolve(repository, configuration), directory];
  await runFile(script, ['snapshot', ...args], { cwd: repository, timeout: 90_000 });
  await check(await member.get(auth + '/me'), 200);
  const receipt = await json<AccountDeletionReceipt>(
    await member.post(auth + '/me/account-deletion', { password }),
    200,
  );
  expect(receipt.reference).toBeTruthy();
  await check(await member.get(auth + '/me'), 401);
  await runFile(script, ['prepare', ...args], { cwd: repository, timeout: 300_000 });

  const recovery = await createRequest.newContext({
    baseURL: 'https://localhost:8443',
    ignoreHTTPSErrors: true,
    timeout: 10_000,
  });
  try {
    const guest = api(recovery);
    const admin = api(recovery, token);
    await expect
      .poll(async () => (await guest.get('/api/v1/health').catch(() => undefined))?.status(), {
        timeout: 30_000,
      })
      .toBe(200);
    const publication = await json<PublicMaterial>(
      await guest.get('/api/v1/materials/' + episode.slug),
      200,
    );
    expect(publication.content.episode?.transcript).toBe(transcript);
    await check(await api(recovery, deleted.token).get(auth + '/me'), 401);
    await check(await api(recovery, deleted.refreshToken).post(auth + '/refresh', {}), 401);
    await check(
      await guest.post(auth + '/email/login', { email: deleted.user.email, password }),
      422,
    );
    await check(await admin.get(backOffice + '/materials/' + sample.privateDraftId), 404);
    const recovered = await json<PublicMaterial>(await guest.get(sample.publicPath), 200);
    expect(recovered).toEqual({ ...sample.story, authorAnonymized: true });
    for (const { publication: translation } of sample.translations) {
      expect(
        await json<PublicTranslation>(
          await guest.get(sample.publicPath + '/translations/' + translation.locale),
          200,
        ),
      ).toEqual(translation);
    }

    const searchPath = '/api/v1/archive/search?q=' + encodeURIComponent('читалището');
    const before = await json<ArchiveSearchPage>(await guest.get(searchPath), 200);
    expect(before.items.map(({ id }) => id)).not.toContain(episode.id);
    let after: string | undefined;
    do {
      const result = await json<RebuildSearchResult>(
        await admin.post(backOffice + '/search/rebuild', after ? { after } : {}),
        200,
      );
      after = result.nextAfter;
    } while (after);
    await expect
      .poll(
        async () => {
          const results = await json<ArchiveSearchPage>(await guest.get(searchPath), 200);
          return results.items.map(({ id }) => id);
        },
        { timeout: 30_000 },
      )
      .toContain(episode.id);

    const restoredSearch = '/api/v1/archive/search?q=' + encodeURIComponent('възстановяването');
    await expect
      .poll(
        async () => {
          const results = await json<ArchiveSearchPage>(await guest.get(restoredSearch), 200);
          return results.items.find(({ id }) => id === sample.story.id)?.authorAnonymized;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    await expect
      .poll(
        async () => {
          const recoveredEnglish = await json<ArchiveSearchPage>(
            await guest.get(englishSearch),
            200,
          );
          return recoveredEnglish.items.find(({ id }) => id === sample.story.id);
        },
        { timeout: 30_000 },
      )
      .toMatchObject({
        canonicalPath: canonicalPath + '/en',
        authorAnonymized: true,
      });
    const english = sample.translations.find(({ publication }) => publication.locale === 'en');
    if (!english) throw new Error('The English edition was not published.');
    await check(
      await admin.post(`${backOffice}/translation-proposals/${english.proposalId}/withdrawal`, {
        expectedPublicationVersion: 1,
        reason: 'Приемателна проверка на свален превод.',
      }),
      204,
    );
    const withdrawn = await (await check(await guest.get(canonicalPath + '/en'), 200)).text();
    expect(withdrawn).toContain('noindex,follow');
    expect(withdrawn).not.toContain('The restore diary');
    expect((await json<ArchiveSearchPage>(await guest.get(englishSearch), 200)).items).toEqual([]);
    expect(await (await check(await guest.get('/sitemap.xml'), 200)).text()).not.toContain(
      canonicalPath + '/en',
    );
    await check(await guest.get(sample.publicPath + '/translations/de'), 200);

    await check(
      await guest.post(
        sample.publicPath + '/reports',
        { reasonCode: 'Privacy', description: 'Синтетичен сигнал за лични данни в текста.' },
        { 'idempotency-key': randomUUID() },
      ),
      202,
    );
    const cases = await json<ModerationCasePage>(
      await admin.get(backOffice + '/moderation-cases'),
      200,
    );
    const privacyCase = cases.items.find(({ targetId }) => targetId === sample.story.id);
    expect(privacyCase?.priority).toBe('High');
    if (!privacyCase) throw new Error('The restored story has no privacy report.');
    const reports = await json<ModerationReportPage>(
      await admin.get(backOffice + '/moderation-cases/' + privacyCase.id + '/reports'),
      200,
    );
    expect(reports.items.map(({ reasonCode }) => reasonCode)).toContain('Privacy');

    const mediaPath = '/api/v1/media/assets/' + assetId;
    await check(await guest.post(mediaPath + '/read-grants', { variant: 'original' }), 401);
    const grant = await json<MediaReadGrant>(
      await admin.post(mediaPath + '/read-grants', { variant: 'original' }),
      201,
    );
    const original = await check(
      await recovery.get(grant.url, {
        headers: authenticated(grant.grant),
        maxRedirects: 0,
      }),
      200,
    );
    expect(await original.body()).toEqual(creative);
    await check(await guest.get(grant.url), 401);

    const now = Math.floor(Date.now() / 1000);
    const snapshotStarted = Number(await readFile(resolve(directory, 'snapshot-start'), 'utf8'));
    const restoreStarted = Number(await readFile(resolve(directory, 'restore-start'), 'utf8'));
    console.log(
      `Restore verified: snapshot age ${now - snapshotStarted}s, restore ${now - restoreStarted}s.`,
    );
  } finally {
    await recovery.dispose();
  }
}
