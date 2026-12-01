import { createHash, createHmac, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { APIRequestContext, APIResponse, Page } from '@playwright/test';
import type { AdDailyMetric } from '../src/app/api/generated/models/ad-daily-metric';
import type { AdPlacementResult } from '../src/app/api/generated/models/ad-placement-result';
import type { AdminUserDetail } from '../src/app/api/generated/models/admin-user-detail';
import type { ArchiveSearchPage } from '../src/app/api/generated/models/archive-search-page';
import type { AuditEventPage } from '../src/app/api/generated/models/audit-event-page';
import type { CatalogDetail } from '../src/app/api/generated/models/catalog-detail';
import type { LoginResponse } from '../src/app/api/generated/models/login-response';
import type { MaterialDetail } from '../src/app/api/generated/models/material-detail';
import type { MediaAsset } from '../src/app/api/generated/models/media-asset';
import type { StorageHealth } from '../src/app/api/generated/models/storage-health';
import type { StorageLocationPage } from '../src/app/api/generated/models/storage-location-page';
import type { UploadSession } from '../src/app/api/generated/models/upload-session';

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

async function check(response: APIResponse, status: number): Promise<APIResponse> {
  const url = new URL(response.url());
  const trace = response.headers()['x-correlation-id'];
  expect(response.status(), `${url.pathname} (correlation ID: ${trace ?? 'unavailable'})`).toBe(
    status,
  );
  return response;
}

async function json<T>(response: APIResponse, status: number): Promise<T> {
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
  };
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
  test.setTimeout(150_000);

  const guest = api(request);
  const contexts = await Promise.all(
    Array.from({ length: 3 }, () =>
      browser.newContext({ baseURL: 'https://localhost', ignoreHTTPSErrors: true }),
    ),
  );
  try {
    const [authorPage, editorPage, adminPage] = await Promise.all(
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
            await author.post(authorPath + '/submissions', { expectedVersion }),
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

    await test.step('Administrator probes the active SFTP profile and the guest sees a real creative', async () => {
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
          creative: { mediaAssetId, destinationUrl: 'https://example.test/sponsor', text: adText },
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

      await guestPage.goto('/');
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
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
