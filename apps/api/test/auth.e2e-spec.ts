import 'dotenv/config';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { mongo } from 'mongoose';
import request from 'supertest';
import { parse } from 'yaml';
import { uuidv7 } from 'uuidv7';
import type { YoutubePublicationConsent } from '../src/publishing/persistence/material.schema';

const databaseUrl = new URL(
  process.env.API_TEST_DATABASE_URL ??
    'mongodb://127.0.0.1:27017/bulgaria_archive?replicaSet=rs0&directConnection=true',
);
databaseUrl.pathname = `/archive_e2e_${randomUUID().replaceAll('-', '')}`;
const port = Number(process.env.API_TEST_PORT ?? 3011);
const baseUrl = `http://127.0.0.1:${port}`;
const api = request(baseUrl);
const db = new mongo.MongoClient(databaseUrl.toString(), {
  serverSelectionTimeoutMS: 4_500,
});
const mailUrl = process.env.MAILPIT_TEST_URL ?? 'http://127.0.0.1:8025';
const auth = '/api/v1/auth';
const randomCredential = (prefix: string) => `${prefix}-${randomUUID()}`;
const details = {
  firstName: 'Мария',
  lastName: 'Димова',
  password: randomCredential('User'),
};
let child: ChildProcess | undefined;
let serverLog = '';
const sensitiveSamples: string[] = [];
const execFileAsync = promisify(execFile);
const base32Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const mediaServiceToken = `${randomUUID()}${randomUUID()}`;
const mediaGrantSecret = `${randomUUID()}${randomUUID()}`;
const mediaReadGrantSecret = `${randomUUID()}${randomUUID()}`;
const mediaProbeToken = `${randomUUID()}${randomUUID()}`;
const storageProbes: string[] = [];
const indexPath = '/archive-materials-v3';
const indexed = new Map<
  string,
  { version: number; document: Record<string, unknown> }
>();
let staleHits:
  | {
      _id: string;
      _source: {
        revision: number;
        materialId?: string;
        translationRevisionId?: string;
        publicationVersion?: number;
      };
      sort: [number, string];
    }[]
  | undefined;
let mappingReceived = false;
let rejectPublishedProjectionFor: string | undefined;
const storageService = createServer((request, response) => {
  if (request.url === indexPath && request.method === 'HEAD') {
    response.writeHead(mappingReceived ? 200 : 404).end();
    return;
  }
  if (request.url === indexPath && request.method === 'PUT') {
    request.resume();
    request.on('end', () => {
      mappingReceived = true;
      response.writeHead(200).end();
    });
    return;
  }
  if (
    request.url?.startsWith(indexPath + '/_doc/') &&
    request.method === 'PUT'
  ) {
    const url = new URL(request.url, 'http://localhost');
    const id = url.pathname.slice(indexPath.length + '/_doc/'.length);
    const version = Number(url.searchParams.get('version'));
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      body += chunk;
    });
    request.on('end', () => {
      const prior = indexed.get(id);
      if (prior && prior.version >= version) {
        response.writeHead(409).end();
        return;
      }
      const document = JSON.parse(body) as Record<string, unknown>;
      if (document.visible === true && rejectPublishedProjectionFor === id) {
        rejectPublishedProjectionFor = undefined;
        response.writeHead(503).end();
        return;
      }
      indexed.set(id, {
        version,
        document,
      });
      response.writeHead(201).end();
    });
    return;
  }
  if (request.url === indexPath + '/_search' && request.method === 'POST') {
    request.resume();
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ hits: { hits: staleHits ?? [] } }));
    return;
  }
  if (request.headers.authorization !== 'Bearer ' + mediaProbeToken) {
    response.writeHead(401).end();
  } else if (
    request.method === 'GET' &&
    request.url === '/internal/media/v1/storage/profiles'
  ) {
    response.setHeader('Content-Type', 'application/json');
    response.end(
      JSON.stringify(['archive', 'secondary', 'denied', 'offline', 'spare']),
    );
  } else {
    const profile = request.url?.match(
      /^\/internal\/media\/v1\/storage\/([a-z]+)\/probe$/,
    )?.[1];
    if (request.method !== 'POST' || !profile) {
      response.writeHead(404).end();
      return;
    }
    storageProbes.push(profile);
    if (profile === 'denied') {
      response.writeHead(403, { 'Content-Type': 'application/problem+json' });
      response.end(JSON.stringify({ code: 'storage_access_denied' }));
    } else {
      response.writeHead(profile === 'offline' ? 503 : 204).end();
    }
  }
});
const backupReportToken = `${randomUUID()}${randomUUID()}`;
const authJwtSecret = randomCredential('Jwt');
const authRefreshSecret = randomCredential('Refresh');
const authForgotSecret = randomCredential('Forgot');
const authConfirmSecret = randomCredential('Confirm');
const authClientIps = new Map<string, string>();
sensitiveSamples.push(
  details.password,
  mediaServiceToken,
  mediaProbeToken,
  backupReportToken,
);

function authClientIp(email: string): string {
  const existing = authClientIps.get(email);
  if (existing) return existing;
  const address = `203.0.113.${authClientIps.size + 1}`;
  authClientIps.set(email, address);
  return address;
}

interface Tokens {
  token: string;
  refreshToken: string;
  tokenExpires: number;
}

interface UploadSession {
  uploadId: string;
  uploadUrl: string;
  grant: string;
  expiresAtUtc: string;
  maxBytes: number;
  attemptVersion: number;
  length: number;
  sha256: string;
}

interface UploadRecord {
  _id: string;
  accountId: string;
  sessionId: string;
  status: string;
  storageLocationId: string;
  fileKey: string;
  expiresAt: Date;
  leaseExpiresAt?: Date;
  activeAttemptId?: string;
  contentType?: string;
  alternativeText?: string;
  rightsEvidence?: string;
  correlationId?: string;
  schemaVersion?: number;
  processingStatus?: string;
  inspectionLeaseExpiresAt?: Date;
  inspectionAttemptId?: string;
  previewFileKey?: string;
  accessStatus?: string;
  accessVersion?: number;
}

interface MaterialResponse {
  id: string;
  slug: string;
  status: string;
  workingStatus?: string;
  workingRevisionNumber?: number;
  publishedRevisionNumber?: number;
  draft: { title: string };
  version: number;
}

interface CatalogResponse {
  id: string;
  slug: string;
  status: string;
  canonicalId?: string;
  version: number;
  fields: Record<string, unknown>;
}

async function waitForApi() {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (child?.exitCode !== null) break;
    try {
      const response = await fetch(baseUrl + '/api/v1/health', {
        signal: AbortSignal.timeout(800),
      });
      if (response.ok) return;
    } catch {
      // The API is still starting.
    }
    await delay(200);
  }
  throw new Error(`Test API did not start.\n${serverLog}`);
}

async function mailHash(email: string, path: string): Promise<string> {
  const query = new URL('/api/v1/search', mailUrl);
  query.searchParams.set('query', `to:${email}`);
  for (let attempt = 0; attempt < 20; attempt++) {
    const list = await fetch(query);
    if (!list.ok)
      throw new Error(`Mailpit search failed with status ${list.status}`);
    const data = (await list.json()) as { messages: { ID: string }[] };
    for (const item of data.messages) {
      const response = await fetch(
        new URL(`/api/v1/message/${item.ID}`, mailUrl),
      );
      const message = (await response.json()) as { Text: string };
      for (const url of message.Text.match(/https?:\/\/[^\s<>]+/g) ?? []) {
        const link = new URL(url);
        const hash = link.searchParams.get('hash');
        if (link.pathname === path && hash) return hash;
      }
    }
    await delay(200);
  }
  throw new Error(`Mailpit has no message containing a ${path} link`);
}

async function register(email: string): Promise<void> {
  await api
    .post(auth + '/email/register')
    .set('X-Forwarded-For', authClientIp(email))
    .send({ ...details, email })
    .expect(204);
}

async function confirm(email: string): Promise<void> {
  const hash = await mailHash(email, '/confirm-email');
  await api
    .post(auth + '/email/confirm')
    .send({ hash })
    .expect(204);
}

async function login(
  email: string,
  password = details.password,
): Promise<Tokens> {
  const result = await api
    .post(auth + '/email/login')
    .set('X-Forwarded-For', authClientIp(email))
    .send({ email, password })
    .expect(200);
  return result.body as Tokens;
}

async function createEditor(): Promise<{
  id: string;
  email: string;
  token: string;
}> {
  const email = `${randomUUID()}@example.test`;
  await register(email);
  await confirm(email);
  const users = db.db().collection<{ _id: string; email: string }>('users');
  await users.updateOne(
    { email },
    { $set: { role: 'Editor' }, $inc: { authVersion: 1 } },
  );
  const account = await users.findOne({ email });
  if (!account) throw new Error('Expected the editor account to exist.');
  const signedIn = await login(email);
  return { id: account._id, email, token: signedIn.token };
}

async function createAdministrator(): Promise<{
  id: string;
  email: string;
  token: string;
}> {
  const email = `${randomUUID()}@example.test`;
  await register(email);
  await confirm(email);
  const users = db.db().collection<{ _id: string; email: string }>('users');
  await users.updateOne(
    { email },
    {
      $set: { role: 'Administrator', mfaEnabled: true },
      $inc: { authVersion: 1 },
    },
  );
  const account = await users.findOne({ email });
  if (!account) throw new Error('Expected the administrator account to exist.');
  const signedIn = await login(email);
  await db
    .db()
    .collection('sessions')
    .updateOne(
      { accountId: account._id },
      { $set: { mfaVerifiedAt: new Date() } },
    );
  return { id: account._id, email, token: signedIn.token };
}

async function createUpload(
  token: string,
  length = 128,
  metadata: { alternativeText?: string; rightsEvidence?: string } = {},
  correlationId?: string,
): Promise<UploadSession> {
  const sha256 = createHash('sha256')
    .update(`${randomUUID()}:${length}`)
    .digest('hex');
  const request = api
    .post('/api/v1/media/uploads')
    .auth(token, { type: 'bearer' });
  if (correlationId) request.set('X-Correlation-ID', correlationId);
  const response = await request
    .send({ purpose: 'material-original', length, sha256, ...metadata })
    .expect(201);
  if (correlationId) {
    assert.equal(response.headers['x-correlation-id'], correlationId);
  }
  const session = response.body as Omit<UploadSession, 'length' | 'sha256'>;
  sensitiveSamples.push(session.grant);
  return { ...session, length, sha256 };
}

function claimUpload(upload: UploadSession) {
  return api
    .post(`/internal/media/v1/uploads/${upload.uploadId}/claim`)
    .auth(mediaServiceToken, { type: 'bearer' })
    .send({ grant: upload.grant });
}

function completeUpload(
  upload: UploadSession,
  attemptId: string,
  overrides: Partial<{
    length: number;
    sha256: string;
    contentType: string;
  }> = {},
) {
  return api
    .post(`/internal/media/v1/uploads/${upload.uploadId}/complete`)
    .auth(mediaServiceToken, { type: 'bearer' })
    .send({
      attemptId,
      length: upload.length,
      sha256: upload.sha256,
      contentType: 'image/png',
      ...overrides,
    });
}

function leaseInspection() {
  return api
    .post('/internal/media/v1/inspections/lease')
    .auth(mediaServiceToken, { type: 'bearer' })
    .send({});
}

function completeInspection(jobId: string, body: Record<string, unknown>) {
  return api
    .post(`/internal/media/v1/inspections/${jobId}/complete`)
    .auth(mediaServiceToken, { type: 'bearer' })
    .send(body);
}

async function createReadGrant(
  token: string,
  assetId: string,
  variant: 'original' | 'preview',
) {
  const response = await api
    .post(`/api/v1/media/assets/${assetId}/read-grants`)
    .auth(token, { type: 'bearer' })
    .send({ variant })
    .expect(201);
  const body = response.body as {
    assetId: string;
    variant: 'original' | 'preview';
    grant: string;
    url: string;
    expiresAtUtc: string;
  };
  sensitiveSamples.push(body.grant);
  return body;
}

function authorizeRead(
  assetId: string,
  variant: 'original' | 'preview',
  grant: string,
) {
  return api
    .post(`/internal/media/v1/assets/${assetId}/authorize-read`)
    .auth(mediaServiceToken, { type: 'bearer' })
    .send({ variant, grant });
}

function totp(secret: string, step = Math.floor(Date.now() / 30_000)): string {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of secret) {
    value = (value << 5) | base32Alphabet.indexOf(character);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', Buffer.from(bytes))
    .update(counter)
    .digest();
  const offset = digest[digest.length - 1] & 15;
  const binary =
    (((digest[offset] & 127) << 24) |
      (digest[offset + 1] << 16) |
      (digest[offset + 2] << 8) |
      digest[offset + 3]) >>>
    0;
  return String(binary % 1_000_000).padStart(6, '0');
}

function bootstrapAdmin(email: string, password: string) {
  return execFileAsync(process.execPath, ['scripts/bootstrap-admin.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl.toString(),
      ADMIN_BOOTSTRAP_CONFIRM: 'CREATE_FIRST_ADMIN',
      ADMIN_BOOTSTRAP_EMAIL: email,
      ADMIN_BOOTSTRAP_PASSWORD: password,
    },
  });
}

void describe('NestJS archive API', { timeout: 60_000 }, () => {
  before(async () => {
    await db.connect();
    const hello: { setName?: string } = await db
      .db()
      .admin()
      .command({ hello: 1 });
    if (!hello.setName)
      throw new Error('The e2e suite requires a MongoDB replica set.');
    storageService.listen(0, '127.0.0.1');
    await once(storageService, 'listening');
    const probeAddress = storageService.address();
    if (!probeAddress || typeof probeAddress === 'string') {
      throw new Error('Unable to start the storage probe fixture.');
    }
    child = spawn(process.execPath, ['dist/main'], {
      env: {
        ...process.env,
        NODE_ENV: 'test',
        APP_PORT: String(port),
        APP_TRUST_PROXY_HOPS: '1',
        FRONTEND_DOMAIN: process.env.FRONTEND_DOMAIN ?? 'http://127.0.0.1:4200',
        DATABASE_URL: databaseUrl.toString(),
        MAIL_HOST: '127.0.0.1',
        MAIL_PORT: process.env.API_TEST_SMTP_PORT ?? '1025',
        MAIL_DEFAULT_EMAIL:
          process.env.MAIL_DEFAULT_EMAIL ?? 'noreply@example.test',
        MAIL_DEFAULT_NAME:
          process.env.MAIL_DEFAULT_NAME ?? 'The Bulgaria We Lost tests',
        MAIL_USER: '',
        MAIL_PASSWORD: '',
        MAIL_IGNORE_TLS: 'true',
        MAIL_SECURE: 'false',
        MAIL_REQUIRE_TLS: 'false',
        AUTH_JWT_SECRET: process.env.AUTH_JWT_SECRET ?? authJwtSecret,
        AUTH_REFRESH_SECRET:
          process.env.AUTH_REFRESH_SECRET ?? authRefreshSecret,
        AUTH_FORGOT_SECRET: process.env.AUTH_FORGOT_SECRET ?? authForgotSecret,
        AUTH_CONFIRM_EMAIL_SECRET:
          process.env.AUTH_CONFIRM_EMAIL_SECRET ?? authConfirmSecret,
        AUTH_MFA_ENCRYPTION_KEY:
          process.env.AUTH_MFA_ENCRYPTION_KEY ??
          'test-only-mfa-encryption-key-material',
        MEDIA_SERVICE_TOKEN: mediaServiceToken,
        MEDIA_UPLOAD_GRANT_SECRET: mediaGrantSecret,
        MEDIA_READ_GRANT_SECRET: mediaReadGrantSecret,
        MEDIA_DEFAULT_STORAGE_LOCATION_ID: 'archive',
        MEDIA_PROBE_ORIGIN: `http://127.0.0.1:${probeAddress.port}`,
        MEDIA_PROBE_TOKEN: mediaProbeToken,
        OPERATIONS_BACKUP_REPORT_TOKEN: backupReportToken,
        OPENSEARCH_URL: `http://127.0.0.1:${probeAddress.port}`,
        OPENSEARCH_INDEX: 'archive-materials-v3',
        MEDIA_ACCOUNT_QUOTA_BYTES: '1024',
        MEDIA_MAX_UPLOAD_BYTES: '33554432',
        AUTH_JWT_TOKEN_EXPIRES_IN:
          process.env.AUTH_JWT_TOKEN_EXPIRES_IN ?? '15m',
        AUTH_REFRESH_TOKEN_EXPIRES_IN:
          process.env.AUTH_REFRESH_TOKEN_EXPIRES_IN ?? '30d',
        AUTH_FORGOT_TOKEN_EXPIRES_IN:
          process.env.AUTH_FORGOT_TOKEN_EXPIRES_IN ?? '30m',
        AUTH_CONFIRM_EMAIL_TOKEN_EXPIRES_IN:
          process.env.AUTH_CONFIRM_EMAIL_TOKEN_EXPIRES_IN ?? '1d',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      serverLog += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      serverLog += chunk.toString();
    });
    await waitForApi();
  });

  after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
    storageService.close();
    try {
      await db.db().dropDatabase();
    } finally {
      await db.close();
    }
  });

  void it('should publish the versioned routes and health check', async () => {
    const correlationId = 'contract-smoke-1';
    await api
      .get('/api/v1/health')
      .set('X-Correlation-ID', correlationId)
      .expect('X-Correlation-ID', correlationId)
      .expect(200, { status: 'ok' });
    const openApi = await api.get('/docs-json').expect(200);
    const generated = openApi.body as {
      paths: Record<string, Record<string, unknown>>;
    };
    const routes = Object.keys(generated.paths);
    assert(routes.includes('/api/v1/auth/email/login'));
    assert(routes.includes('/api/admin/v1/me'));

    const contract = parse(
      await readFile(
        resolve(process.cwd(), '../../contracts/openapi/v1.yaml'),
        'utf8',
      ),
    ) as {
      paths: Record<string, Record<string, unknown>>;
      components: {
        schemas: {
          StoryLocaleCode: { enum: string[] };
          InterfaceLocaleCode: { enum: string[] };
        };
      };
    };
    const contractRoutes = Object.keys(contract.paths).filter(
      (path) =>
        path.startsWith('/api/') ||
        path.startsWith('/internal/operations/v1/') ||
        (path.startsWith('/internal/media/v1/') &&
          !path.startsWith('/internal/media/v1/storage/')),
    );
    assert.deepEqual(routes.sort(), contractRoutes.sort());
    for (const path of routes) {
      const methods = (item: Record<string, unknown>) =>
        Object.keys(item).filter((key) =>
          ['get', 'put', 'post', 'delete', 'patch', 'head'].includes(key),
        );
      assert.deepEqual(
        methods(generated.paths[path]).sort(),
        methods(contract.paths[path]).sort(),
      );
    }

    const registry = await api.get('/api/v1/locales').expect(200);
    const { storyLocales, interfaceLocales, defaultInterfaceLocale } =
      registry.body as {
        storyLocales: { code: string; nativeName: string; direction: string }[];
        interfaceLocales: string[];
        defaultInterfaceLocale: string;
      };
    assert.equal(storyLocales.length, 20);
    assert.equal(new Set(storyLocales.map(({ code }) => code)).size, 20);
    assert.deepEqual(
      storyLocales.map(({ code }) => code),
      contract.components.schemas.StoryLocaleCode.enum,
    );
    assert.deepEqual(interfaceLocales, ['bg', 'en']);
    assert.deepEqual(
      interfaceLocales,
      contract.components.schemas.InterfaceLocaleCode.enum,
    );
    assert.equal(defaultInterfaceLocale, 'bg');
    assert(storyLocales.every(({ nativeName }) => nativeName.trim().length));
    assert.deepEqual(
      storyLocales.filter(({ direction }) => direction === 'rtl'),
      [
        { code: 'ar', nativeName: 'العربية', direction: 'rtl' },
        { code: 'he', nativeName: 'עברית', direction: 'rtl' },
      ],
    );
  });

  void it('should persist the current account’s independent locale preferences', async () => {
    const path = auth + '/me/locale-preferences';
    const defaults = { interfaceLocale: 'bg', readingLocale: null };
    await api.get(path).expect(401);
    await api.patch(path).send({ interfaceLocale: 'en' }).expect(401);

    const email = `${randomUUID()}@example.test`;
    await register(email);
    await confirm(email);
    const { token } = await login(email);
    const read = () => api.get(path).auth(token, { type: 'bearer' });
    const update = (body: object) =>
      api.patch(path).auth(token, { type: 'bearer' }).send(body);

    await read().expect('Cache-Control', 'no-store').expect(200, defaults);
    await Promise.all([
      update({ interfaceLocale: ' EN ' }).expect(200),
      update({ readingLocale: 'zh-hans' }).expect(200),
    ]);
    await read().expect(200, {
      interfaceLocale: 'en',
      readingLocale: 'zh-Hans',
    });

    for (const body of [
      {},
      { interfaceLocale: null },
      { interfaceLocale: 'de', readingLocale: 'bg' },
      { readingLocale: 'zh-CN' },
      { readingLocale: ['bg'] },
    ]) {
      await update(body).expect(422);
    }

    const nextSession = await login(email);
    await api
      .get(path)
      .auth(nextSession.token, { type: 'bearer' })
      .expect(200, {
        interfaceLocale: 'en',
        readingLocale: 'zh-Hans',
      });
    await update({ readingLocale: null }).expect(200, {
      interfaceLocale: 'en',
      readingLocale: null,
    });
    const other = await createEditor();
    await api
      .get(path)
      .auth(other.token, { type: 'bearer' })
      .expect(200, defaults);
  });

  void it('should normalize story languages and reject unsupported codes on creation', async () => {
    const { token } = await createEditor();
    const create = (path: string, language: string) =>
      api
        .post(path)
        .auth(token, { type: 'bearer' })
        .send({ type: 'Story', language, title: 'Проверка на езика' });

    for (const [path, input, canonical] of [
      ['/api/v1/author/materials', ' sr-cYRL ', 'sr-Cyrl'],
      ['/api/admin/v1/materials', 'ZH-HANS', 'zh-Hans'],
    ]) {
      const created = await create(path, input).expect(201);
      assert.equal(created.body.language, canonical);
      await create(path, 'zz').expect(422);
    }
  });

  void it('should return the shared Problem Details envelope', async () => {
    const correlationId = 'contract-problem-1';
    const problem = await api
      .post(auth + '/email/login')
      .set('X-Correlation-ID', correlationId)
      .send({ email: 'not-an-email', password: 'short' })
      .expect('Content-Type', /application\/problem\+json/)
      .expect('X-Correlation-ID', correlationId)
      .expect(422);

    assert.equal(problem.body.status, 422);
    assert.equal(problem.body.traceId, correlationId);
    assert.equal(typeof problem.body.code, 'string');
  });

  void it('should isolate translation proposals and publish only one current language revision', async () => {
    const author = await createEditor();
    const editor = await createEditor();
    const email = `${randomUUID()}@example.test`;
    await register(email);
    await confirm(email);
    const contributor = await login(email);
    const materials = '/api/admin/v1/materials';
    const created = await api
      .post(materials)
      .auth(author.token, { type: 'bearer' })
      .send({
        type: 'Story',
        language: 'bg',
        title: 'История със собствени права',
      })
      .expect(201);
    const { id, slug } = created.body as MaterialResponse;
    const originalUrl = `${materials}/${id}`;
    const originalPublicUrl = '/api/v1/materials/' + slug;
    const languages = originalPublicUrl + '/translations';
    const authorMaterial = '/api/v1/author/materials/' + id;
    const list = authorMaterial + '/translation-proposals';
    const source = authorMaterial + '/translation-source';
    const proposal = (location: string, token: string) =>
      api.get(location).auth(token, { type: 'bearer' });
    const body = (title: string) => ({
      content: {
        title,
        summary: 'Zusammenfassung',
        blocks: [
          { id: randomUUID(), type: 'Paragraph', text: 'Ein Textabschnitt.' },
        ],
        rights: { publicDisplayAllowed: false },
        mediaRefs: [{ mediaId: randomUUID() }],
      },
    });
    const start = (
      token: string,
      locale: string,
      sourceRevisionNumber: number,
      title: string,
    ) =>
      api
        .post(list)
        .auth(token, { type: 'bearer' })
        .send({ locale, sourceRevisionNumber, ...body(title) });
    const deletionPreview = auth + '/me/account-deletion-preview';
    const preview = (token: string) => proposal(deletionPreview, token);
    const empty = {
      retainedMaterials: 0,
      materialDrafts: 0,
      retainedTranslations: 0,
      translationDrafts: 0,
    };
    await api.get(deletionPreview).expect(401);
    await preview(contributor.token)
      .expect('Cache-Control', 'private, no-store')
      .expect(200, empty);
    await preview(author.token).expect(200, { ...empty, materialDrafts: 1 });
    await api.get(languages).expect(404);
    await proposal(source, contributor.token).expect(404);
    const ownerSource = await proposal(source, author.token).expect(200);
    assert.equal(ownerSource.body.owned, true);
    assert.equal(ownerSource.body.revisionNumber, 1);
    await start(contributor.token, 'en', 1, 'Private original').expect(404);
    await start(author.token, 'en', 1, 'Private working translation').expect(
      201,
    );

    await api
      .patch(originalUrl)
      .auth(author.token, { type: 'bearer' })
      .set('If-Match', String(created.headers.etag))
      .send({
        body: 'Публикуван оригинал.',
        categoryIds: [randomUUID()],
        topicIds: [randomUUID()],
        sourceIds: [randomUUID()],
        rights: {
          publicDisplayAllowed: true,
          statement: 'Разрешено показване.',
        },
      })
      .expect(200);
    const transition = (action: string, expectedVersion: number) =>
      api
        .post(originalUrl + '/transitions')
        .auth(author.token, { type: 'bearer' })
        .send({
          action,
          expectedVersion,
          reason: 'Приемателна проверка на преводи.',
        });
    await transition('SubmitForReview', 2).expect(200);
    await transition('StartReview', 3).expect(200);
    const initialPublication = await transition('Publish', 4).expect(200);
    const contributorSource = await proposal(source, contributor.token).expect(
      200,
    );
    assert.equal(contributorSource.body.owned, false);
    assert.equal(contributorSource.body.revisionNumber, 2);
    await api.get(languages).expect(200, { locales: [] });
    await start(contributor.token, 'bg', 2, 'Original language').expect(422);
    await start(contributor.token, 'xx', 2, 'Unknown language').expect(422);
    await start(contributor.token, 'de', 1, 'Stale original').expect(412);

    const [first, second] = await Promise.all([
      start(author.token, ' DE ', 2, 'Erster Entwurf').expect(201),
      start(contributor.token, 'de', 2, 'Zweiter Entwurf').expect(201),
    ]);
    assert.equal(first.body.locale, 'de');
    assert.notEqual(first.body.contributorId, second.body.contributorId);
    assert.equal(
      await db
        .db()
        .collection('materialTranslations')
        .countDocuments({ materialId: id, locale: 'de' }),
      1,
    );
    await start(contributor.token, 'de', 2, 'Duplicate proposal').expect(409);
    const firstUrl = String(first.headers.location);
    const secondUrl = String(second.headers.location);
    await proposal(firstUrl, contributor.token).expect(404);
    await api.get(firstUrl).expect(401);
    const mine = await proposal(list, contributor.token).expect(200);
    assert.deepEqual(
      mine.body.items.map((item: { id: string }) => item.id),
      [second.body.id],
    );

    const save = (url: string, token: string, etag: string, title: string) =>
      api
        .put(url)
        .auth(token, { type: 'bearer' })
        .set('If-Match', etag)
        .send(body(title));
    await save(
      firstUrl,
      contributor.token,
      String(first.headers.etag),
      'Forbidden content',
    ).expect(404);
    await api
      .put(firstUrl)
      .auth(author.token, { type: 'bearer' })
      .send(body('Missing version'))
      .expect(428);
    const updates = await Promise.all([
      save(
        firstUrl,
        author.token,
        String(first.headers.etag),
        'Aktueller Entwurf A',
      ),
      save(
        firstUrl,
        author.token,
        String(first.headers.etag),
        'Aktueller Entwurf B',
      ),
    ]);
    assert.deepEqual(updates.map(({ status }) => status).sort(), [200, 412]);
    const update = updates.find(({ status }) => status === 200);
    if (!update) throw new Error('Expected one successful draft save.');
    assert.equal(update.body.revisionNumber, 2);

    const submit = (url: string, token: string, etag: string) =>
      api
        .post(url + '/submissions')
        .auth(token, { type: 'bearer' })
        .set('If-Match', etag);
    const [firstSubmit, firstRetry] = await Promise.all([
      submit(firstUrl, author.token, String(update.headers.etag)).expect(200),
      submit(firstUrl, author.token, String(update.headers.etag)).expect(200),
    ]);
    assert.deepEqual(firstSubmit.body, firstRetry.body);
    assert.equal(firstSubmit.body.status, 'Submitted');
    assert.equal(firstSubmit.headers.etag, firstRetry.headers.etag);
    await save(
      firstUrl,
      author.token,
      String(firstSubmit.headers.etag),
      'Submitted edit',
    ).expect(409);
    const secondSubmission = await submit(
      secondUrl,
      contributor.token,
      String(second.headers.etag),
    ).expect(200);
    await api.get(languages + '/de').expect(404);
    await api.get(languages).expect(200, { locales: [] });

    const editorial = '/api/admin/v1/translation-proposals/';
    const queue = editorial.slice(0, -1);
    await proposal(queue, contributor.token).expect(403);
    const germanQueue = await proposal(queue, editor.token)
      .query({ status: 'Submitted', locale: 'de' })
      .expect(200);
    assert.deepEqual(
      new Set(germanQueue.body.items.map((item: { id: string }) => item.id)),
      new Set([first.body.id, second.body.id]),
    );
    await proposal(queue, editor.token)
      .query({ status: 'Submitted', locale: 'ja' })
      .expect(200, { items: [] });
    const correctionPath = editorial + second.body.id + '/change-requests';
    const correction = (token: string, reason: string, tag: string) =>
      api
        .post(correctionPath)
        .auth(token, { type: 'bearer' })
        .set('If-Match', tag)
        .send({ reason });
    const note = 'Уточни датата в превода.';
    const submittedTag = String(secondSubmission.headers.etag);
    await correction(contributor.token, note, submittedTag).expect(403);
    await correction(editor.token, '  ', submittedTag).expect(422);
    const corrected = await correction(editor.token, note, submittedTag).expect(
      200,
    );
    assert.equal(corrected.body.status, 'ChangesRequested');
    await correction(editor.token, note, submittedTag).expect(412);
    const returned = await proposal(secondUrl, contributor.token).expect(200);
    assert.equal(returned.body.correctionNote, note);
    const returnedQueue = await proposal(queue, editor.token)
      .query({ status: 'ChangesRequested', locale: 'de' })
      .expect(200);
    assert.equal(returnedQueue.body.items[0].id, second.body.id);
    const correctedDraft = await save(
      secondUrl,
      contributor.token,
      String(corrected.headers.etag),
      'Korrigierter Entwurf',
    ).expect(200);
    const secondSubmit = await submit(
      secondUrl,
      contributor.token,
      String(correctedDraft.headers.etag),
    ).expect(200);
    assert.equal(secondSubmit.body.correctionNote, undefined);
    assert.equal(
      (
        await db
          .db()
          .collection('auditEvents')
          .findOne({ targetId: id, action: 'TranslationChangesRequested' })
      )?.reason,
      note,
    );

    await api
      .patch(originalUrl)
      .auth(author.token, { type: 'bearer' })
      .set('If-Match', String(initialPublication.headers.etag))
      .send({ title: 'Ново заглавие на оригинала' })
      .expect(200);
    assert.equal(
      (await proposal(source, contributor.token).expect(200)).body
        .revisionNumber,
      2,
    );
    await transition('Publish', 6).expect(200);
    const comparison = await proposal(
      editorial + second.body.id + '/comparison',
      editor.token,
    ).expect(200);
    assert.equal(comparison.headers.etag, secondSubmit.headers.etag);
    assert.equal(
      comparison.body.contributorName,
      details.firstName + ' ' + details.lastName,
    );
    assert.equal(
      comparison.body.source.content.title,
      'История със собствени права',
    );
    assert.equal(comparison.body.source.revisionNumber, 2);
    assert.equal(
      comparison.body.currentSource.content.title,
      'Ново заглавие на оригинала',
    );
    assert.equal(comparison.body.currentSource.revisionNumber, 3);

    const approval = (
      proposalId: string,
      etag: string,
      token = editor.token,
      reviewedOriginalRevisionNumber = 3,
    ) =>
      api
        .post(editorial + proposalId + '/publication')
        .auth(token, { type: 'bearer' })
        .set('If-Match', etag)
        .send({
          expectedPublicationVersion: 0,
          reviewedOriginalRevisionNumber,
        });
    await approval(
      first.body.id,
      String(firstSubmit.headers.etag),
      contributor.token,
    ).expect(403);
    await approval(
      first.body.id,
      String(firstSubmit.headers.etag),
      editor.token,
      2,
    ).expect(412);
    const review = await proposal(
      editorial + first.body.id,
      editor.token,
    ).expect(200);
    assert.equal(review.body.currentOriginalRevisionNumber, 3);
    assert.equal(review.body.publicationVersion, 0);
    const candidates = [
      { submitted: firstSubmit, url: firstUrl, token: author.token },
      { submitted: secondSubmit, url: secondUrl, token: contributor.token },
    ];
    const approvals = await Promise.all(
      candidates.map(({ submitted }) =>
        approval(submitted.body.id, String(submitted.headers.etag)),
      ),
    );
    assert.deepEqual(approvals.map(({ status }) => status).sort(), [200, 412]);
    const approvedIndex = approvals.findIndex(({ status }) => status === 200);
    const approved = approvals[approvedIndex];
    assert.equal(approved.body.status, 'Published');
    await api.get(languages).expect(200, { locales: ['de'] });
    const translated = await api.get(languages + '/de').expect(200);
    assert.deepEqual(translated.body, {
      locale: 'de',
      materialId: id,
      slug,
      revisionNumber: approved.body.revisionNumber,
      sourceRevisionNumber: 2,
      content: approved.body.content,
    });
    assert(!('rights' in translated.body.content));
    assert(!('mediaRefs' in translated.body.content));
    assert.equal(
      await db
        .db()
        .collection('auditEvents')
        .countDocuments({ targetId: id, action: 'TranslationPublished' }),
      1,
    );
    const newApproval = await db
      .db()
      .collection('auditEvents')
      .findOne({ targetId: id, action: 'TranslationPublished' });
    assert.equal(newApproval?.metadata.reviewedOriginalRevisionNumber, 3);

    const reportKey = randomUUID();
    const report = (translationLocale: string, key = reportKey) =>
      api
        .post(originalPublicUrl + '/reports')
        .set('X-Forwarded-For', '192.0.2.42')
        .set('Idempotency-Key', key)
        .send({
          reasonCode: 'Privacy',
          translationLocale,
          description: 'Сигнал за немския превод.',
        });
    await report('de').expect(202);
    await report('DE').expect(202);
    await report('ar').expect(409);
    await report('ar', randomUUID()).expect(404);
    await report('xx', randomUUID()).expect(422);
    const cases = (
      await api
        .get('/api/admin/v1/moderation-cases')
        .auth(editor.token, { type: 'bearer' })
        .expect(200)
    ).body.items as { id: string; targetId: string; reportCount: number }[];
    const moderationCase = cases.find(({ targetId }) => targetId === id);
    assert(moderationCase);
    assert.equal(moderationCase.reportCount, 1);
    const reportsPath = `/api/admin/v1/moderation-cases/${moderationCase.id}/reports`;
    const reports = () =>
      api.get(reportsPath).auth(editor.token, { type: 'bearer' }).expect(200);
    const filed = await reports();
    assert.deepEqual(filed.body.items[0].translation, {
      locale: 'de',
      revisionNumber: approved.body.revisionNumber,
    });
    assert.equal(filed.body.items[0].revisionNumber, 3);
    assert.doesNotMatch(filed.text, /revisionId|requestHash|payloadHash/);

    const sitemapPath = '/api/v1/archive/sitemap.xml';
    const canonical = '/materials/' + slug;
    const searchPath = '/api/v1/archive/search';
    const slots = db.db().collection<{
      _id: string;
      publishedRevisionId: string;
    }>('materialTranslations');
    const searchHit = async (locale: string) => {
      const slot = await slots.findOne({ materialId: id, locale });
      assert(slot);
      return {
        _id: slot._id,
        _source: {
          revision: 3,
          materialId: id,
          translationRevisionId: slot.publishedRevisionId,
          publicationVersion: 1,
        },
        sort: [1, slot._id] as [number, string],
      };
    };
    const germanHit = await searchHit('de');
    for (
      let attempt = 0;
      attempt < 75 && !indexed.get(germanHit._id);
      attempt++
    ) {
      await delay(150);
    }
    const germanDocument = indexed.get(germanHit._id)?.document;
    assert.equal(
      germanDocument?.translationRevisionId,
      germanHit._source.translationRevisionId,
    );
    assert.equal(germanDocument?.language, 'de');
    assert.deepEqual(germanDocument?.texts, {
      german: {
        title: translated.body.content.title,
        summary: translated.body.content.summary,
        body: 'Ein Textabschnitt.',
      },
    });
    staleHits = [germanHit];
    try {
      const search = await api
        .get(searchPath)
        .query({ language: 'DE' })
        .expect(200);
      assert.deepEqual(
        search.body.items.map(
          (item: { canonicalPath: string }) => item.canonicalPath,
        ),
        [canonical + '/de'],
      );
      await api
        .get(searchPath)
        .query({ language: 'bg' })
        .expect(200, { items: [] });
      await api.get(searchPath).expect(200, { items: [] });
    } finally {
      staleHits = undefined;
    }
    const translatedHead = (
      await api.get(originalPublicUrl + '/de/share-head').expect(200)
    ).text;
    assert(translatedHead.includes(canonical + '/de"'));
    assert.match(translatedHead, /hreflang="de"/);
    assert.match(translatedHead, /hreflang="bg"/);
    assert.match(translatedHead, /hreflang="x-default"/);
    assert(
      (await api.get(sitemapPath).expect(200)).text.includes(
        canonical + '/de</loc>',
      ),
    );

    const next = candidates[approvedIndex];
    await save(
      next.url,
      next.token,
      String(approved.headers.etag),
      'Neuer Entwurf',
    ).expect(200);
    await api.get(languages + '/de').expect(200, translated.body);
    await preview(author.token).expect(200, {
      ...empty,
      retainedMaterials: 1,
      retainedTranslations: approvedIndex === 0 ? 1 : 0,
      translationDrafts: 2,
    });
    await preview(contributor.token).expect(200, {
      ...empty,
      retainedTranslations: approvedIndex === 1 ? 1 : 0,
      translationDrafts: 1,
    });
    await preview(editor.token).expect(200, empty);
    const publishedQueue = await proposal(queue, editor.token)
      .query({ status: 'Published', locale: 'de' })
      .expect(200);
    assert.equal(publishedQueue.body.items[0].id, approved.body.id);
    const publishedReview = await proposal(
      editorial + approved.body.id + '/comparison',
      editor.token,
    )
      .query({ view: 'published' })
      .expect(200);
    assert.deepEqual(
      publishedReview.body.proposal.content,
      translated.body.content,
    );
    const arabic = await start(author.token, 'ar', 3, 'صورة من الأرشيف').expect(
      201,
    );
    const arabicSubmitted = await submit(
      String(arabic.headers.location),
      author.token,
      String(arabic.headers.etag),
    ).expect(200);
    await approval(arabic.body.id, String(arabicSubmitted.headers.etag)).expect(
      200,
    );
    const withdrawal = (token: string, expectedPublicationVersion: number) =>
      api
        .post(editorial + approved.body.id + '/withdrawal')
        .auth(token, { type: 'bearer' })
        .send({
          expectedPublicationVersion,
          reason: 'Проверка на езиковата версия.',
        });
    await withdrawal(contributor.token, 1).expect(403);
    await withdrawal(editor.token, 0).expect(422);
    await withdrawal(editor.token, 2).expect(412);
    await withdrawal(editor.token, 1).expect(204);
    await report('de', randomUUID()).expect(404);
    await report('de').expect(202);
    assert.deepEqual((await reports()).body, filed.body);
    staleHits = [germanHit];
    try {
      await api
        .get(searchPath)
        .query({ language: 'de' })
        .expect(200, { items: [] });
    } finally {
      staleHits = undefined;
    }
    const withdrawnHead = (
      await api.get(originalPublicUrl + '/de/share-head').expect(200)
    ).text;
    assert.match(withdrawnHead, /noindex,follow/);
    assert(!withdrawnHead.includes(translated.body.content.title as string));
    const originalHead = (
      await api.get(originalPublicUrl + '/share-head').expect(200)
    ).text;
    assert.match(originalHead, /hreflang="ar"/);
    assert.doesNotMatch(originalHead, /hreflang="de"/);
    const sitemap = (await api.get(sitemapPath).expect(200)).text;
    assert(sitemap.includes(canonical + '/ar</loc>'));
    assert(!sitemap.includes(canonical + '/de</loc>'));
    await api.get(languages).expect(200, { locales: ['ar'] });
    await api.get(languages + '/de').expect(404);
    await api.get(languages + '/ar').expect(200);
    const preservedDraft = await proposal(next.url, next.token).expect(200);
    assert.equal(preservedDraft.body.status, 'Draft');
    assert.equal(preservedDraft.body.content.title, 'Neuer Entwurf');
    assert.equal(
      await db
        .db()
        .collection('auditEvents')
        .countDocuments({ targetId: id, action: 'TranslationWithdrawn' }),
      1,
    );
    const original = await api.get(originalPublicUrl).expect(200);
    assert.equal(original.body.content.title, 'Ново заглавие на оригинала');
    const arabicHit = await searchHit('ar');
    await transition('Withdraw', 7).expect(200);
    staleHits = [arabicHit];
    try {
      await api
        .get(searchPath)
        .query({ language: 'ar' })
        .expect(200, { items: [] });
    } finally {
      staleHits = undefined;
    }
    await api.get(languages).expect(404);
    await api.get(languages + '/ar').expect(404);
    const withdrawnSitemap = (await api.get(sitemapPath).expect(200)).text;
    assert(!withdrawnSitemap.includes(canonical));
  });

  void it('should require email confirmation and prevent registration from choosing a role', async () => {
    const email = `${randomUUID()}@example.test`;
    await api
      .post(auth + '/email/register')
      .send({ ...details, email, role: 'Administrator' })
      .expect(204);
    await api
      .post(auth + '/email/login')
      .send({ email, password: details.password })
      .expect(422);
    await confirm(email);
    const { token } = await login(email);
    const profile = await api
      .get(auth + '/me')
      .auth(token, { type: 'bearer' })
      .expect(200);
    const profileBody = profile.body as Record<string, unknown>;
    assert.equal(profileBody.email, email);
    assert.equal(profileBody.firstName, details.firstName);
    assert.equal(profileBody.role, 'User');
    assert(!('passwordHash' in profileBody));
    assert.equal(profile.headers['cache-control'], 'no-store');
    await api
      .get('/api/admin/v1/me')
      .auth(token, { type: 'bearer' })
      .expect(403);
  });

  void it('should rotate once under concurrent refresh and reject access after logout', async () => {
    const email = `${randomUUID()}@example.test`;
    await register(email);
    await confirm(email);
    const { refreshToken } = await login(email);
    const call = () =>
      api.post(auth + '/refresh').auth(refreshToken, { type: 'bearer' });
    const results = await Promise.all([call(), call()]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 401]);
    const success = results.find((r) => r.status === 200);
    if (!success) throw new Error('Expected a successful refresh');
    const next = success.body as Tokens;
    assert.notEqual(next.refreshToken, refreshToken);
    await api
      .post(auth + '/logout')
      .auth(next.token, { type: 'bearer' })
      .expect(204);
    await api
      .get(auth + '/me')
      .auth(next.token, { type: 'bearer' })
      .expect(401);
    await api
      .post(auth + '/refresh')
      .auth(next.refreshToken, { type: 'bearer' })
      .expect(401);
  });

  void it('should accept one parallel password reset and revoke the previous session', async () => {
    const email = `${randomUUID()}@example.test`;
    await register(email);
    await confirm(email);
    const old = await login(email);
    await api
      .post(auth + '/forgot/password')
      .send({ email: 'missing@example.test' })
      .expect(204);
    await api
      .post(auth + '/forgot/password')
      .send({ email })
      .expect(204);
    const hash = await mailHash(email, '/password-change');
    const password = randomCredential('Reset');
    sensitiveSamples.push(password);
    const call = () =>
      api.post(auth + '/reset/password').send({ hash, password });
    const results = await Promise.all([call(), call()]);
    assert.deepEqual(results.map((r) => r.status).sort(), [204, 422]);
    await api
      .get(auth + '/me')
      .auth(old.token, { type: 'bearer' })
      .expect(401);
    await api
      .post(auth + '/refresh')
      .auth(old.refreshToken, { type: 'bearer' })
      .expect(401);
    await login(email, password);
  });

  void it('should use the current stored role and revoke tokens after a role change', async () => {
    const email = `${randomUUID()}@example.test`;
    await register(email);
    await confirm(email);
    const user = await login(email);
    const users = db.db().collection('users');
    await users.updateOne(
      { email },
      { $set: { role: 'Editor' }, $inc: { authVersion: 1 } },
    );
    await api
      .get(auth + '/me')
      .auth(user.token, { type: 'bearer' })
      .expect(401);
    const editor = await login(email);
    const principal = await api
      .get('/api/admin/v1/me')
      .auth(editor.token, { type: 'bearer' })
      .expect(200);
    const principalBody = principal.body as Record<string, unknown>;
    assert.equal(principalBody.role, 'Editor');
    assert.deepEqual(principalBody.permissions, [
      'BackOffice.Access',
      'Editorial.Manage',
    ]);
  });

  void it('should bootstrap one administrator, verify MFA and consume recovery codes once', async () => {
    const email = `admin-${randomUUID()}@example.test`;
    const password = `Admin-${randomUUID()}-password`;
    sensitiveSamples.push(password);
    const bootstrap = await bootstrapAdmin(email, password);
    assert.match(bootstrap.stdout, /Created the first administrator/);
    assert(!bootstrap.stdout.includes(password));
    await assert.rejects(
      bootstrapAdmin(`second-${email}`, password),
      /administrator already exists/i,
    );

    const first = await login(email, password);
    sensitiveSamples.push(first.token, first.refreshToken);
    await api.get('/api/admin/v1/me').expect(401);
    const mfaRequired = await api
      .get('/api/admin/v1/me')
      .auth(first.token, { type: 'bearer' })
      .expect(403);
    assert.equal((mfaRequired.body as { code: string }).code, 'mfa_required');
    await api
      .post(auth + '/mfa/enrollment')
      .auth(first.token, { type: 'bearer' })
      .send({ currentPassword: randomCredential('Wrong') })
      .expect(422);
    const enrollment = await api
      .post(auth + '/mfa/enrollment')
      .auth(first.token, { type: 'bearer' })
      .send({ currentPassword: password })
      .expect(200);
    const secret = (enrollment.body as { secret: string }).secret;
    sensitiveSamples.push(secret);
    assert.match(secret, /^[A-Z2-7]{32}$/);
    assert.match(
      (enrollment.body as { provisioningUri: string }).provisioningUri,
      /^otpauth:\/\/totp\//,
    );
    const confirmed = await api
      .post(auth + '/mfa/enrollment/confirm')
      .auth(first.token, { type: 'bearer' })
      .send({ code: totp(secret) })
      .expect(200);
    const codes = (confirmed.body as { recoveryCodes: string[] }).recoveryCodes;
    assert.equal(codes.length, 10);
    sensitiveSamples.push(...codes);
    const principal = await api
      .get('/api/admin/v1/me')
      .auth(first.token, { type: 'bearer' })
      .expect(200);
    assert.equal((principal.body as { role: string }).role, 'Administrator');
    assert.equal(
      typeof (principal.body as { mfaVerifiedAtUtc: string }).mfaVerifiedAtUtc,
      'string',
    );

    const second = await login(email, password);
    await api
      .get('/api/admin/v1/me')
      .auth(second.token, { type: 'bearer' })
      .expect(403);
    await api
      .post(auth + '/mfa/verify')
      .auth(second.token, { type: 'bearer' })
      .send({ code: totp(secret, Math.floor(Date.now() / 30_000) + 1) })
      .expect(204);
    await api
      .get('/api/admin/v1/me')
      .auth(second.token, { type: 'bearer' })
      .expect(200);

    const recovered = await login(email, password);
    await api
      .post(auth + '/mfa/recover')
      .auth(recovered.token, { type: 'bearer' })
      .send({ recoveryCode: codes[0] })
      .expect(204);
    await api
      .get('/api/admin/v1/me')
      .auth(recovered.token, { type: 'bearer' })
      .expect(200);
    const replay = await login(email, password);
    await api
      .post(auth + '/mfa/recover')
      .auth(replay.token, { type: 'bearer' })
      .send({ recoveryCode: codes[0] })
      .expect(422);

    await api
      .post(auth + '/logout/all')
      .auth(second.token, { type: 'bearer' })
      .expect(204);
    for (const token of [first.token, second.token, recovered.token]) {
      await api
        .get(auth + '/me')
        .auth(token, { type: 'bearer' })
        .expect(401);
    }
    await api
      .post(auth + '/refresh')
      .auth(first.refreshToken, { type: 'bearer' })
      .expect(401);
  });

  void it('should atomically claim and idempotently complete a bound upload grant', async () => {
    const email = `${randomUUID()}@example.test`;
    await register(email);
    await confirm(email);
    const signedIn = await login(email);
    const correlationId = `upload-acceptance-${randomUUID()}`;
    const upload = await createUpload(
      signedIn.token,
      256,
      {
        alternativeText: 'Архивна снимка на заводския двор.',
        rightsEvidence: 'Личен архив; писмено разрешение от дарителя.',
      },
      correlationId,
    );
    assert.match(upload.uploadUrl, new RegExp(`${upload.uploadId}$`));
    assert.equal(upload.maxBytes, upload.length);
    assert.equal(upload.attemptVersion, 1);

    const persisted = await db
      .db()
      .collection<UploadRecord>('mediaUploads')
      .findOne({ _id: upload.uploadId });
    assert.equal(persisted?.storageLocationId, 'archive');
    assert.match(persisted?.fileKey ?? '', /^[a-f0-9]{64}$/);
    assert.match(persisted?.sessionId ?? '', /^[0-9a-f-]{36}$/);
    assert.equal(
      persisted?.alternativeText,
      'Архивна снимка на заводския двор.',
    );
    assert.equal(
      persisted?.rightsEvidence,
      'Личен архив; писмено разрешение от дарителя.',
    );
    assert.equal(persisted?.correlationId, correlationId);
    assert.equal(persisted?.schemaVersion, 3);

    await api
      .post(`/internal/media/v1/uploads/${upload.uploadId}/claim`)
      .send({ grant: upload.grant })
      .expect(401);
    const claims = await Promise.all([
      claimUpload(upload),
      claimUpload(upload),
    ]);
    assert.deepEqual(
      claims.map((response) => response.status).sort(),
      [200, 409],
    );
    const accepted = claims.find((response) => response.status === 200);
    if (!accepted) throw new Error('Expected one accepted upload claim.');
    const claim = accepted.body as {
      attemptId: string;
      attemptVersion: number;
      object: { storageLocationId: string; fileKey: string };
      length: number;
      sha256: string;
    };
    assert.equal(claim.attemptVersion, 1);
    assert.equal(claim.object.storageLocationId, 'archive');
    assert.equal(claim.length, upload.length);
    assert.equal(claim.sha256, upload.sha256);

    await completeUpload(upload, claim.attemptId, {
      length: upload.length + 1,
    }).expect(422);
    await completeUpload(upload, claim.attemptId, {
      sha256: '0'.repeat(64),
    }).expect(422);
    await completeUpload(upload, claim.attemptId).expect(204);
    await completeUpload(upload, claim.attemptId).expect(204);
    await completeUpload(upload, claim.attemptId, {
      contentType: 'application/pdf',
    }).expect(409);

    const completed = await db
      .db()
      .collection<UploadRecord>('mediaUploads')
      .findOne({ _id: upload.uploadId });
    assert.equal(completed?.status, 'Completed');
    assert.equal(completed?.contentType, 'image/png');

    const asset = await api
      .get(`/api/v1/media/assets/${upload.uploadId}`)
      .auth(signedIn.token, { type: 'bearer' })
      .expect(200);
    assert.equal(
      asset.body.alternativeText,
      'Архивна снимка на заводския двор.',
    );
    assert.equal(
      asset.body.rightsEvidence,
      'Личен архив; писмено разрешение от дарителя.',
    );
    assert.equal(asset.body.correlationId, correlationId);
  });

  void it('should reject revoked and expired sessions and replace an expired claim lease', async () => {
    const email = `${randomUUID()}@example.test`;
    await register(email);
    await confirm(email);
    const firstLogin = await login(email);
    const revoked = await createUpload(firstLogin.token);
    await api
      .post(auth + '/logout')
      .auth(firstLogin.token, { type: 'bearer' })
      .expect(204);
    const revokedClaim = await claimUpload(revoked).expect(403);
    assert.equal(revokedClaim.body.code, 'upload_session_revoked');

    const active = await login(email);
    const expired = await createUpload(active.token);
    const uploads = db.db().collection<UploadRecord>('mediaUploads');
    await uploads.updateOne(
      { _id: expired.uploadId },
      { $set: { expiresAt: new Date(Date.now() - 1_000) } },
    );
    const expiredClaim = await claimUpload(expired).expect(403);
    assert.equal(expiredClaim.body.code, 'upload_grant_expired');

    const retried = await createUpload(active.token);
    const firstClaim = await claimUpload(retried).expect(200);
    await uploads.updateOne(
      { _id: retried.uploadId },
      { $set: { leaseExpiresAt: new Date(Date.now() - 1_000) } },
    );
    const secondClaim = await claimUpload(retried).expect(200);
    assert.notEqual(firstClaim.body.attemptId, secondClaim.body.attemptId);
    await completeUpload(retried, firstClaim.body.attemptId).expect(409);
    await completeUpload(retried, secondClaim.body.attemptId).expect(204);
  });

  void it('should lease inspection idempotently and revoke prior read grants immediately', async () => {
    const signedIn = await createEditor();
    const upload = await createUpload(signedIn.token, 384);
    const uploadClaim = await claimUpload(upload).expect(200);
    await completeUpload(upload, uploadClaim.body.attemptId, {
      contentType: 'video/webm',
    }).expect(204);

    const uploads = db.db().collection<UploadRecord>('mediaUploads');
    await uploads.updateMany(
      { _id: { $ne: upload.uploadId }, status: 'Completed' },
      { $set: { processingStatus: 'Failed' } },
    );

    await api.post('/internal/media/v1/inspections/lease').send({}).expect(401);
    const firstLease = await leaseInspection().expect(200);
    assert.equal(firstLease.body.jobId, upload.uploadId);
    assert.match(firstLease.body.previewObject.fileKey, /^[a-f0-9]{64}$/);
    assert.notEqual(
      firstLease.body.previewObject.fileKey,
      firstLease.body.object.fileKey,
    );
    await leaseInspection().expect(204);

    await uploads.updateOne(
      { _id: upload.uploadId },
      { $set: { inspectionLeaseExpiresAt: new Date(Date.now() - 1_000) } },
    );
    const secondLease = await leaseInspection().expect(200);
    assert.notEqual(firstLease.body.attemptId, secondLease.body.attemptId);
    assert.notEqual(
      firstLease.body.previewObject.fileKey,
      secondLease.body.previewObject.fileKey,
    );

    const acceptedResult = {
      attemptId: secondLease.body.attemptId as string,
      outcome: 'inspected',
      length: upload.length,
      sha256: upload.sha256,
      contentType: 'video/webm',
      previewObject: secondLease.body.previewObject as Record<string, string>,
      previewLength: upload.length,
      previewSha256: upload.sha256,
      previewContentType: 'video/mp4',
      extractedText: '$Архивен разказ, който чака редактор.',
    };
    await completeInspection(upload.uploadId, {
      ...acceptedResult,
      attemptId: firstLease.body.attemptId,
      previewObject: firstLease.body.previewObject,
    }).expect(409);
    await completeInspection(upload.uploadId, {
      ...acceptedResult,
      previewObject: {
        ...secondLease.body.previewObject,
        fileKey: '0'.repeat(64),
      },
    }).expect(422);
    await completeInspection(upload.uploadId, acceptedResult).expect(204);
    await completeInspection(upload.uploadId, acceptedResult).expect(204);
    await completeInspection(upload.uploadId, {
      ...acceptedResult,
      previewSha256: '0'.repeat(64),
    }).expect(409);

    const asset = await api
      .get(`/api/v1/media/assets/${upload.uploadId}`)
      .auth(signedIn.token, { type: 'bearer' })
      .expect(200);
    assert.equal(asset.body.processingStatus, 'Ready');
    assert.deepEqual(asset.body.variants, ['original', 'preview']);
    assert.equal(asset.body.extractedText, undefined);
    const galleryItem = '/api/admin/v1/media-assets/' + upload.uploadId;
    const ownerView = await api
      .get(galleryItem)
      .auth(signedIn.token, { type: 'bearer' })
      .expect(200);
    assert.equal(ownerView.body.extractedText, acceptedResult.extractedText);
    const anotherEditor = await createEditor();
    await api
      .get(galleryItem)
      .auth(anotherEditor.token, { type: 'bearer' })
      .expect(404);
    for (const [editor, expectedStatus] of [
      [signedIn, 200],
      [anotherEditor, 422],
    ] as const) {
      const path = '/api/v1/author/materials';
      const created = await api
        .post(path)
        .auth(editor.token, { type: 'bearer' })
        .send({ type: 'Episode', title: 'Архивен епизод', language: 'bg' })
        .expect(201);
      const response = await api
        .patch(path + '/' + created.body.id)
        .auth(editor.token, { type: 'bearer' })
        .set('If-Match', created.headers.etag as string)
        .send({
          mediaRefs: [{ mediaId: upload.uploadId, role: 'archive', order: 0 }],
        })
        .expect(expectedStatus);
      if (expectedStatus === 200)
        assert.equal(response.body.draft.mediaRefs[0].mediaId, upload.uploadId);
      else assert.equal(response.body.code, 'author_media_unavailable');
    }

    const previewGrant = await createReadGrant(
      signedIn.token,
      upload.uploadId,
      'preview',
    );
    assert.equal(
      previewGrant.url,
      `${upload.uploadUrl.replace('/uploads/', '/assets/')}/preview`,
    );
    await api
      .post(`/internal/media/v1/assets/${upload.uploadId}/authorize-read`)
      .send({ variant: 'preview', grant: previewGrant.grant })
      .expect(401);
    const previewDecision = await authorizeRead(
      upload.uploadId,
      'preview',
      previewGrant.grant,
    ).expect(200);
    assert.equal(
      previewDecision.body.object.fileKey,
      secondLease.body.previewObject.fileKey,
    );
    await authorizeRead(upload.uploadId, 'original', previewGrant.grant).expect(
      403,
    );

    await uploads.updateOne(
      { _id: upload.uploadId },
      { $set: { accessStatus: 'Hidden' } },
    );
    const hidden = await authorizeRead(
      upload.uploadId,
      'preview',
      previewGrant.grant,
    ).expect(403);
    assert.equal(hidden.body.code, 'media_access_revoked');
    const hiddenItem = await api
      .get(galleryItem)
      .auth(signedIn.token, { type: 'bearer' })
      .expect(200);
    assert.equal(hiddenItem.body.extractedText, undefined);
    await uploads.updateOne(
      { _id: upload.uploadId },
      { $set: { accessStatus: 'Active' } },
    );
    await api
      .post(auth + '/logout')
      .auth(signedIn.token, { type: 'bearer' })
      .expect(204);
    const revoked = await authorizeRead(
      upload.uploadId,
      'preview',
      previewGrant.grant,
    ).expect(403);
    assert.equal(revoked.body.code, 'media_session_revoked');
  });

  void it('should enforce quota and release an expired reservation transactionally', async () => {
    const email = `${randomUUID()}@example.test`;
    await register(email);
    await confirm(email);
    const signedIn = await login(email);
    const first = await createUpload(signedIn.token, 800);
    await claimUpload(first).expect(200);
    await api
      .post('/api/v1/media/uploads')
      .auth(signedIn.token, { type: 'bearer' })
      .send({
        purpose: 'source-document',
        length: 800,
        sha256: createHash('sha256').update('quota').digest('hex'),
      })
      .expect(413);

    await db
      .db()
      .collection<UploadRecord>('mediaUploads')
      .updateOne(
        { _id: first.uploadId },
        { $set: { expiresAt: new Date(Date.now() - 1_000) } },
      );
    await api
      .post('/api/v1/media/uploads')
      .auth(signedIn.token, { type: 'bearer' })
      .send({
        purpose: 'source-document',
        length: 800,
        sha256: createHash('sha256').update('active-lease').digest('hex'),
      })
      .expect(413);
    await db
      .db()
      .collection<UploadRecord>('mediaUploads')
      .updateOne(
        { _id: first.uploadId },
        { $set: { leaseExpiresAt: new Date(Date.now() - 1_000) } },
      );
    await createUpload(signedIn.token, 800);
    const firstRecord = await db
      .db()
      .collection<UploadRecord>('mediaUploads')
      .findOne({ _id: first.uploadId });
    if (!firstRecord) throw new Error('Expected the first quota reservation.');
    const quota = await db
      .db()
      .collection<{ _id: string; reservedBytes: number }>('mediaQuotas')
      .findOne({ _id: firstRecord.accountId });
    assert.equal(quota?.reservedBytes, 800);
  });

  void it('should publish the editorial starter catalog and accept a guest report', async () => {
    const starter = JSON.parse(
      await readFile(resolve('content/editorial-starter.json'), 'utf8'),
    ) as {
      category: { slug: string; isVisible: boolean };
      topic: { slug: string };
      sources: { slug: string; title: string; url: string }[];
      materials: {
        type: 'Document' | 'Episode';
        title: string;
        summary: string;
        body: string;
        rights: { publicDisplayAllowed: boolean; statement: string };
        episode?: { transcript: string };
      }[];
    };
    const author = await createEditor();
    const reviewer = await createEditor();
    const editor = { type: 'bearer' } as const;
    const catalog = '/api/admin/v1/catalog';
    const createEntry = async (kind: string, input: object) => {
      const response = await api
        .post(`${catalog}/${kind}`)
        .auth(author.token, editor)
        .send(input)
        .expect(201);
      return response.body as CatalogResponse;
    };
    const category = await createEntry('categories', starter.category);
    const topic = await createEntry('topics', starter.topic);
    const transitionCatalog = async (
      kind: string,
      entry: CatalogResponse,
      action: string,
    ) => {
      const response = await api
        .post(`${catalog}/${kind}/${entry.id}/transitions`)
        .auth(reviewer.token, editor)
        .send({ action, expectedVersion: entry.version })
        .expect(200);
      return response.body as CatalogResponse;
    };
    await transitionCatalog('categories', category, 'Approve');
    await transitionCatalog(
      'topics',
      await transitionCatalog('topics', topic, 'Propose'),
      'Publish',
    );
    const categoryPage = await api
      .get('/api/v1/catalog/categories/' + starter.category.slug)
      .expect(200);
    assert.equal(categoryPage.body.id, category.id);
    const topicPage = await api
      .get('/api/v1/catalog/topics/' + starter.topic.slug)
      .expect(200);
    assert.equal(topicPage.body.id, topic.id);
    const sourceIds: string[] = [];
    for (const source of starter.sources) {
      const entry = await createEntry('sources', source);
      sourceIds.push(entry.id);
    }

    let episode: MaterialResponse | undefined;
    for (const { type, title, ...draft } of starter.materials) {
      const materials = '/api/admin/v1/materials';
      const created = await api
        .post(materials)
        .auth(author.token, editor)
        .send({ type, language: 'bg', title })
        .expect(201);
      const entry = created.body as MaterialResponse;
      const path = materials + '/' + entry.id;
      const publicPath = '/api/v1/materials/' + entry.slug;
      const updated = await api
        .patch(path)
        .auth(author.token, editor)
        .set('If-Match', String(created.headers.etag))
        .send({
          ...draft,
          sourceIds,
          topicIds: [topic.id],
          categoryIds: [category.id],
        })
        .expect(200);
      await api.get(publicPath).expect(404);
      const transition = async (
        action: string,
        expectedVersion: number,
        token: string,
      ) => {
        const response = await api
          .post(path + '/transitions')
          .auth(token, editor)
          .send({ action, expectedVersion })
          .expect(200);
        return response.body as MaterialResponse;
      };
      const submitted = await transition(
        'SubmitForReview',
        (updated.body as MaterialResponse).version,
        author.token,
      );
      const reviewing = await transition(
        'StartReview',
        submitted.version,
        reviewer.token,
      );
      await transition('Publish', reviewing.version, reviewer.token);
      const published = await api.get(publicPath).expect(200);
      assert.equal(published.body.content.title, title);
      assert.deepEqual(published.body.content.sourceIds, sourceIds);
      assert.equal(published.body.content.rights.publicDisplayAllowed, true);
      assert.match(String(published.body.content.body), /Кредит/);
      if (type === 'Episode') {
        episode = entry;
        assert.equal(
          published.body.content.episode.transcript,
          draft.episode?.transcript,
        );
        assert.deepEqual(
          (
            published.body.episode.sources as { title: string; url: string }[]
          ).map(({ title, url }) => ({ title, url })),
          starter.sources.map(({ title, url }) => ({ title, url })),
        );
        assert.equal(published.body.episode.youtubeVideoId, undefined);
      }
    }
    assert(episode);
    const sitemap = await api.get('/api/v1/archive/sitemap.xml').expect(200);
    assert.ok(sitemap.text.includes('/materials/' + episode.slug + '</loc>'));
    await api
      .post('/api/v1/materials/' + episode.slug + '/reports')
      .set('Idempotency-Key', randomUUID())
      .send({
        reasonCode: 'Inaccuracy',
        description: 'Приемателен сигнал за справката.',
      })
      .expect(202);
    const queue = await api
      .get('/api/admin/v1/moderation-cases')
      .auth(reviewer.token, editor)
      .query({ status: 'Open' })
      .expect(200);
    assert.ok(
      (queue.body.items as { targetId: string }[]).some(
        ({ targetId }) => targetId === episode.id,
      ),
    );
  });

  void it('should review, target, count and stop advertisements with administrator MFA', async () => {
    const admin = await createAdministrator();
    const editor = await createEditor();
    const advertisers = '/api/admin/v1/advertisers';
    const campaigns = '/api/admin/v1/ad-campaigns';
    const placement = '/api/v1/ads/placement';
    const count = '/api/v1/ads/interactions';
    const auth = { type: 'bearer' } as const;
    await api.get(advertisers).expect(401);
    await api.get(advertisers).auth(editor.token, auth).expect(403);
    const advertiser = (
      await api
        .post(advertisers)
        .auth(admin.token, auth)
        .send({
          name: 'Архивна книжарница',
          contact: 'sponsor@example.test',
          active: true,
        })
        .expect(201)
    ).body as { id: string; version: number };
    const assetId = uuidv7();
    const category = uuidv7();
    await db
      .db()
      .collection<{ _id: string } & Record<string, unknown>>('categories')
      .insertOne({
        _id: category,
        kind: 'categories',
        status: 'Approved',
        isVisible: true,
        slug: 'ad-test-category',
        name: 'Архивна тестова категория',
      });
    await db
      .db()
      .collection<{ _id: string } & Record<string, unknown>>('mediaUploads')
      .insertOne({
        _id: assetId,
        purpose: 'advertisement-creative',
        status: 'Completed',
        processingStatus: 'Ready',
        accessStatus: 'Active',
        accessVersion: 1,
        rightsEvidence: 'Потвърдено право за публикуване',
        contentType: 'image/png',
        previewContentType: 'image/png',
        previewLength: 100,
        previewStorageLocationId: 'archive',
        previewFileKey: 'a'.repeat(64),
      });
    const now = Date.now();
    const draft = {
      advertiserId: advertiser.id,
      name: 'Подкрепа на архива',
      placement: 'Category',
      contextId: category,
      startsAtUtc: new Date(now - 60_000).toISOString(),
      endsAtUtc: new Date(now + 3_600_000).toISOString(),
      creative: {
        mediaAssetId: assetId,
        destinationUrl: 'https://example.test/sponsor',
        text: 'Архивни издания',
      },
    };
    const created = (
      await api.post(campaigns).auth(admin.token, auth).send(draft).expect(201)
    ).body as { id: string; version: number };
    const path = campaigns + '/' + created.id;
    const target = { placement: 'Category', contextId: category };
    const lookup = () => api.get(placement).query(target).expect(200);
    const transition = (action: string, expectedVersion: number) =>
      api
        .post(path + '/transitions')
        .auth(admin.token, auth)
        .send({ action, expectedVersion });
    assert.deepEqual((await lookup()).body, {});
    await transition('Approve', 1).expect(422);
    await transition('SubmitForReview', 1).expect(200);
    assert.deepEqual((await lookup()).body, {});
    await transition('Approve', 2).expect(200);
    assert.deepEqual(
      (
        await api
          .get(placement)
          .query({ placement: 'Episode', contextId: category })
          .expect(200)
      ).body,
      {},
    );
    assert.deepEqual(
      (
        await api
          .get(placement)
          .query({ placement: 'Category', contextId: uuidv7() })
          .expect(200)
      ).body,
      {},
    );
    const response = (await lookup()).body as {
      ad: { grant: string; mediaAssetId: string; text: string };
    };
    assert.equal(response.ad.mediaAssetId, assetId);
    assert.equal(response.ad.text, draft.creative.text);
    assert(!JSON.stringify(response).includes('sponsor@example.test'));
    const grant = response.ad.grant;
    sensitiveSamples.push(grant);
    await authorizeRead(assetId, 'preview', grant).expect(200);
    await authorizeRead(assetId, 'original', grant).expect(403);
    await Promise.all([
      api.post(count).send({ grant, event: 'Impression' }).expect(204),
      api.post(count).send({ grant, event: 'Impression' }).expect(204),
    ]);
    await api.post(count).send({ grant, event: 'Click' }).expect(204);
    const day = new Date().toISOString().slice(0, 10);
    const report = () =>
      api
        .get(path + '/metrics')
        .auth(admin.token, auth)
        .query({ from: day, to: day })
        .expect(200);
    assert.deepEqual((await report()).body, [
      { day, placement: 'Category', impressions: 1, clicks: 1 },
    ]);
    await api
      .patch(path)
      .auth(admin.token, auth)
      .send({
        ...draft,
        expectedVersion: 3,
        creative: { ...draft.creative, destinationUrl: 'http://example.test' },
      })
      .expect(422);
    const changed = await api
      .patch(path)
      .auth(admin.token, auth)
      .send({
        ...draft,
        expectedVersion: 3,
        creative: {
          ...draft.creative,
          destinationUrl: 'https://example.test/next',
        },
      })
      .expect(200);
    assert.equal(changed.body.reviewStatus, 'InReview');
    await authorizeRead(assetId, 'preview', grant).expect(403);
    assert.deepEqual((await lookup()).body, {});
    await transition('Approve', 3).expect(412);
    await transition('Approve', 4).expect(200);
    const periodRows = db.db().collection<{ _id: string }>('ad_campaigns');
    await periodRows.updateOne(
      { _id: created.id },
      { $set: { endsAt: new Date(now - 1) } },
    );
    assert.deepEqual((await lookup()).body, {});
    await periodRows.updateOne(
      { _id: created.id },
      {
        $set: {
          endsAt: new Date(now + 60_000),
          startsAt: new Date(now + 20_000),
        },
      },
    );
    assert.deepEqual((await lookup()).body, {});
    await periodRows.updateOne(
      { _id: created.id },
      { $set: { startsAt: new Date(now - 1) } },
    );
    const advertiserPath = advertisers + '/' + advertiser.id;
    const changeAdvertiser = (active: boolean, expectedVersion: number) =>
      api
        .patch(advertiserPath)
        .auth(admin.token, auth)
        .send({
          active,
          expectedVersion,
          name: 'Архивна книжарница',
          contact: 'sponsor@example.test',
        })
        .expect(200);
    await changeAdvertiser(false, advertiser.version);
    assert.deepEqual((await lookup()).body, {});
    await changeAdvertiser(true, advertiser.version + 1);
    const afterChange = (await lookup()).body.ad.grant as string;
    await transition('Stop', 5).expect(200);
    await authorizeRead(assetId, 'preview', afterChange).expect(403);
    await api
      .post(count)
      .send({ grant: afterChange, event: 'Click' })
      .expect(204);
    assert.deepEqual((await lookup()).body, {});
    assert.equal((await report()).body[0].clicks, 1);
    assert.ok(
      await db.db().collection('auditEvents').findOne({
        targetId: created.id,
        targetType: 'Advertising',
        action: 'CampaignStop',
      }),
    );
    await db
      .db()
      .collection('sessions')
      .updateMany({ accountId: admin.id }, { $unset: { mfaVerifiedAt: '' } });
    await api.get(advertisers).auth(admin.token, auth).expect(403);
  });

  void it('should publish verified episode revisions and serve safe share metadata', async () => {
    const author = await createEditor();
    const reviewer = await createEditor();
    const sourceId = uuidv7();
    const sources = db.db().collection('sources');
    await sources.insertOne({
      _id: sourceId as unknown as mongo.ObjectId,
      status: 'Active',
      verification: { status: 'Unverified' },
      rights: { publicDisplayAllowed: true },
      title: 'Архивен опис',
      url: 'https://example.test/archive',
      archiveReference: { fund: '18', inventory: '3' },
    });
    const title = 'Епизод „Архив“ & <пример>';
    const created = await api
      .post('/api/admin/v1/materials')
      .auth(author.token, { type: 'bearer' })
      .send({ type: 'Episode', language: 'bg', title })
      .expect(201);
    const initial = created.body as MaterialResponse;
    const adminPath = '/api/admin/v1/materials/' + initial.id;
    const publicPath = '/api/v1/materials/' + initial.slug;
    const patch = (
      token: string,
      etag: string,
      body: Record<string, unknown>,
    ) =>
      api
        .patch(adminPath)
        .auth(token, { type: 'bearer' })
        .set('If-Match', etag)
        .send(body);
    const transition = (
      token: string,
      action: string,
      expectedVersion: number,
      reason?: string,
    ) =>
      api
        .post(adminPath + '/transitions')
        .auth(token, { type: 'bearer' })
        .send({
          action,
          expectedVersion,
          ...(reason ? { reason } : {}),
        });
    await api.get(publicPath).expect(404);
    const unpublishedHead = await api
      .get(publicPath + '/share-head')
      .expect(200);
    assert.match(unpublishedHead.text, /noindex,follow/);
    assert.doesNotMatch(unpublishedHead.text, /Епизод/);
    await patch(author.token, created.headers.etag as string, {
      episode: { chapters: [{ startSeconds: 3, title: ' ' }] },
    }).expect(422);
    const episode = {
      youtubeUrl: 'https://youtu.be/abcDEF123_0?si=ignored',
      transcript: 'Транскрипция от първата редакция.',
      chapters: [
        { startSeconds: 80, title: 'Разказ' },
        { startSeconds: 0, title: 'Начало' },
      ],
    };
    await patch(author.token, created.headers.etag as string, {
      summary: 'Резюме "за споделяне"',
      categoryIds: [uuidv7()],
      topicIds: [uuidv7()],
      sourceIds: [sourceId],
      rights: { publicDisplayAllowed: true, statement: 'Разрешение от автора' },
      episode,
    }).expect(200);
    await transition(author.token, 'SubmitForReview', 2).expect(200);
    const review = await transition(reviewer.token, 'StartReview', 3).expect(
      200,
    );
    assert.deepEqual(review.body.publicationBlockers, [
      'episode_provenance_required',
      'episode_verified_sources_required',
    ]);
    await transition(reviewer.token, 'Publish', 4).expect(422);
    await sources.updateOne(
      { _id: sourceId as unknown as mongo.ObjectId },
      { $set: { 'verification.status': 'Verified' } },
    );
    await patch(reviewer.token, review.headers.etag as string, {
      provenance: 'Редакционен запис по архивен опис.',
    }).expect(200);
    const published = await transition(reviewer.token, 'Publish', 5).expect(
      200,
    );
    const visible = await api.get(publicPath).expect(200);
    assert.equal(visible.body.episode.youtubeVideoId, 'abcDEF123_0');
    assert.equal(visible.body.content.episode.youtubeUrl, undefined);
    assert.equal(visible.body.content.episode.transcript, episode.transcript);
    assert.deepEqual(visible.body.episode.sources, [
      {
        id: sourceId,
        title: 'Архивен опис',
        url: 'https://example.test/archive',
        reference: 'ф. 18, оп. 3',
      },
    ]);
    const head = await api
      .get(publicPath + '/share-head')
      .expect(200)
      .expect('Content-Type', /text\/html/)
      .expect('Cache-Control', 'no-store');
    const frontend = new URL(
      process.env.FRONTEND_DOMAIN ?? 'http://127.0.0.1:4200',
    ).origin;
    assert.match(head.text, /&amp; &lt;пример&gt;/);
    assert.match(head.text, /Резюме &quot;за споделяне&quot;/);
    assert.ok(
      head.text.includes(`content="${frontend}/materials/${initial.slug}"`),
    );
    assert.ok(
      head.text.includes(`content="${frontend}/assets/episode-share.png"`),
    );
    const next = await patch(reviewer.token, published.headers.etag as string, {
      episode: {
        ...episode,
        youtubeUrl: 'https://youtube.com.example.test/watch?v=abcDEF123_0',
      },
    }).expect(200);
    assert.equal(
      (await api.get(publicPath).expect(200)).body.episode.youtubeVideoId,
      'abcDEF123_0',
    );
    await transition(
      reviewer.token,
      'Publish',
      next.body.version as number,
    ).expect(200);
    const fallback = await api.get(publicPath).expect(200);
    assert.equal(fallback.body.episode.youtubeVideoId, undefined);
    assert.equal(fallback.body.content.episode.transcript, episode.transcript);
    await sources.updateOne(
      { _id: sourceId as unknown as mongo.ObjectId },
      { $set: { 'rights.publicDisplayAllowed': false } },
    );
    assert.deepEqual(
      (await api.get(publicPath).expect(200)).body.episode.sources,
      [],
    );
    await transition(
      reviewer.token,
      'Withdraw',
      8,
      'Епизодът е свален.',
    ).expect(200);
    await api.get(publicPath).expect(404);
    assert.doesNotMatch(
      (await api.get(publicPath + '/share-head').expect(200)).text,
      /og:title/,
    );
  });

  void it('should version, review, publish and hide materials transactionally', async () => {
    const author = await createEditor();
    const reviewer = await createEditor();
    const upload = await createUpload(author.token, 256, {
      alternativeText: 'Архивна снимка към материала.',
      rightsEvidence: 'Писмено разрешение за публично показване.',
    });
    const uploadClaim = await claimUpload(upload).expect(200);
    await completeUpload(upload, uploadClaim.body.attemptId).expect(204);

    const created = await api
      .post('/api/admin/v1/materials')
      .auth(author.token, { type: 'bearer' })
      .set('X-Correlation-ID', `material-create-${randomUUID()}`)
      .send({ type: 'Story', language: 'bg', title: 'Първа чернова' })
      .expect(201);
    const initial = created.body as MaterialResponse;
    assert.equal(initial.version, 1);
    assert.equal(initial.workingRevisionNumber, 1);
    assert.equal(initial.workingStatus, 'Draft');
    assert.equal(
      created.headers.location,
      `/api/admin/v1/materials/${initial.id}`,
    );

    await api
      .get(`/api/admin/v1/materials/${initial.id}`)
      .auth(reviewer.token, { type: 'bearer' })
      .expect(404);
    const missingPrecondition = await api
      .patch(`/api/admin/v1/materials/${initial.id}`)
      .auth(author.token, { type: 'bearer' })
      .send({ title: 'Промяна без версия' })
      .expect(428);
    assert.equal(missingPrecondition.body.code, 'precondition_required');

    const categoryId = randomUUID();
    const topicId = randomUUID();
    const sourceId = randomUUID();
    const placeId = uuidv7();
    const update = {
      title: 'Завършена редакторска чернова',
      body: 'Историята на мястото, проверена по архивни източници.',
      categoryIds: [categoryId],
      topicIds: [topicId],
      sourceIds: [sourceId],
      placeIds: [placeId],
      historicalYear: 1964,
      mediaRefs: [{ mediaId: upload.uploadId, role: 'hero', order: 0 }],
      rights: {
        publicDisplayAllowed: true,
        statement: 'Правата за материала са проверени.',
      },
      changeSummary: 'Добавени източници, права и основна снимка.',
    };
    const updateCall = () =>
      api
        .patch(`/api/admin/v1/materials/${initial.id}`)
        .auth(author.token, { type: 'bearer' })
        .set('If-Match', created.headers.etag as string)
        .send(update);
    const competingUpdates = await Promise.all([updateCall(), updateCall()]);
    assert.deepEqual(
      competingUpdates.map((response) => response.status).sort(),
      [200, 412],
    );
    const updatedResponse = competingUpdates.find(
      (response) => response.status === 200,
    );
    if (!updatedResponse) throw new Error('Expected one successful update.');
    const updated = updatedResponse.body as MaterialResponse;
    assert.equal(updated.version, 2);
    assert.equal(updated.workingRevisionNumber, 2);

    const initialRevision = await api
      .get(`/api/admin/v1/materials/${initial.id}/revisions/1`)
      .auth(author.token, { type: 'bearer' })
      .expect(200);
    assert.equal(initialRevision.body.content.title, 'Първа чернова');
    const firstRevisionPage = await api
      .get(`/api/admin/v1/materials/${initial.id}/revisions`)
      .auth(author.token, { type: 'bearer' })
      .expect(200);
    assert.deepEqual(
      (firstRevisionPage.body.items as { revisionNumber: number }[]).map(
        (item) => item.revisionNumber,
      ),
      [2, 1],
    );

    const transition = (
      token: string,
      action: string,
      expectedVersion: number,
      reason?: string,
    ) =>
      api
        .post(`/api/admin/v1/materials/${initial.id}/transitions`)
        .auth(token, { type: 'bearer' })
        .set('X-Correlation-ID', `material-${action}-${randomUUID()}`)
        .send({ action, expectedVersion, ...(reason ? { reason } : {}) });

    const submitted = await transition(
      author.token,
      'SubmitForReview',
      updated.version,
    ).expect(200);
    assert.equal((submitted.body as MaterialResponse).version, 3);
    await api
      .get(`/api/admin/v1/materials/${initial.id}`)
      .auth(reviewer.token, { type: 'bearer' })
      .expect(200);
    const reviewerList = await api
      .get('/api/admin/v1/materials')
      .auth(reviewer.token, { type: 'bearer' })
      .expect(200);
    assert(
      (reviewerList.body.items as { id: string }[]).some(
        (item) => item.id === initial.id,
      ),
    );

    const reviewing = await transition(reviewer.token, 'StartReview', 3).expect(
      200,
    );
    assert.equal((reviewing.body as MaterialResponse).version, 4);

    const blocked = await transition(reviewer.token, 'Publish', 4).expect(422);
    assert.equal(blocked.body.code, 'publication_rights_missing');
    assert.equal(
      blocked.body.detail,
      `media_rights_missing:${upload.uploadId}`,
    );
    assert.equal(
      await db
        .db()
        .collection('auditEvents')
        .countDocuments({ targetId: initial.id }),
      4,
    );

    const uploads = db.db().collection<UploadRecord>('mediaUploads');
    await uploads.updateOne(
      { _id: upload.uploadId },
      { $set: { processingStatus: 'Ready', accessStatus: 'Active' } },
    );
    await db
      .db()
      .collection<{ _id: string; language: string }>('materials')
      .updateOne({ _id: initial.id }, { $set: { language: 'bg-BG' } });
    rejectPublishedProjectionFor = initial.id;
    const publishedResponse = await transition(
      reviewer.token,
      'Publish',
      4,
    ).expect(200);
    const published = publishedResponse.body as MaterialResponse;
    assert.equal(published.status, 'Published');
    assert.equal(published.publishedRevisionNumber, 2);
    assert.equal(published.version, 5);

    const publicUrl = `/api/v1/materials/${published.slug}`;
    const publicMaterial = await api.get(publicUrl).expect(200);
    assert.equal(publicMaterial.body.language, 'bg-BG');
    assert.equal(publicMaterial.body.slug, initial.slug);
    assert.equal(publicMaterial.body.revisionNumber, 2);
    assert.equal(publicMaterial.body.content.title, update.title);
    const admin = await createAdministrator();
    const search = '/api/v1/archive/search';
    const rebuild = '/api/admin/v1/search/rebuild';
    await api
      .post(rebuild)
      .auth(reviewer.token, { type: 'bearer' })
      .send({})
      .expect(403);
    const outbox = db.db().collection('outboxEvents');
    const retriedFilter = {
      aggregateId: initial.id,
      searchFailures: { $gte: 1 },
      searchProjectedAt: { $exists: true },
    };
    for (
      let attempt = 0;
      attempt < 85 && !(await outbox.findOne(retriedFilter));
      attempt++
    ) {
      await delay(150);
    }
    assert(await outbox.findOne(retriedFilter));
    const originalTexts = indexed.get(initial.id)?.document.texts as {
      bulgarian: { title: string };
    };
    assert.equal(originalTexts.bulgarian.title, update.title);

    await api
      .post(rebuild)
      .auth(admin.token, { type: 'bearer' })
      .send({})
      .expect(200);
    await api
      .post(rebuild)
      .auth(admin.token, { type: 'bearer' })
      .send({})
      .expect(200);
    assert.equal(indexed.get(initial.id)?.document.revision, 2);
    staleHits = [
      { _id: initial.id, _source: { revision: 2 }, sort: [1, initial.id] },
    ];
    const nextId = uuidv7();
    staleHits.push({
      _id: nextId,
      _source: { revision: 1 },
      sort: [0, nextId],
    });
    const found = await api
      .get(search)
      .query({ q: update.title, limit: 1 })
      .expect(200);
    assert.equal(found.body.items[0].title, update.title);
    assert.equal(indexed.get(initial.id)?.document.historicalYear, 1964);
    assert.deepEqual(indexed.get(initial.id)?.document.placeIds, [placeId]);
    assert.equal(
      (
        await api
          .get(search)
          .query({ placeId, fromYear: 1964, toYear: 1964 })
          .expect(200)
      ).body.items[0].id,
      initial.id,
    );
    assert.deepEqual(
      (
        await api
          .get(search)
          .query({ placeId: uuidv7(), fromYear: 1964 })
          .expect(200)
      ).body.items,
      [],
    );
    assert.deepEqual(
      (await api.get(search).query({ fromYear: 1965 }).expect(200)).body.items,
      [],
    );
    await api.get(search).query({ fromYear: 1970, toYear: 1960 }).expect(400);
    const sitemap = await api
      .get('/api/v1/archive/sitemap.xml')
      .expect('Content-Type', /application\/xml/)
      .expect(200);
    const origin = new URL(
      process.env.FRONTEND_DOMAIN ?? 'http://127.0.0.1:4200',
    ).origin;
    assert(sitemap.text.includes(`<loc>${origin}/</loc>`));
    assert(sitemap.text.includes(`<loc>${origin}/bulgaria</loc>`));
    assert(sitemap.text.includes('/materials/' + published.slug + '</loc>'));

    assert.equal(typeof found.body.nextCursor, 'string');
    await api
      .get(search)
      .query({ q: update.title, cursor: found.body.nextCursor })
      .expect(200);
    await api
      .get(search)
      .query({ q: 'друго', cursor: found.body.nextCursor })
      .expect(400);

    const cursor = (
      await api
        .get(search)
        .query({ q: update.title, cursor: 'invalid' })
        .expect(400)
    ).body;
    assert.equal(cursor.code, 'invalid_cursor');
    assert.deepEqual(
      (await api.get(search).query({ type: 'Episode' }).expect(200)).body.items,
      [],
    );

    await uploads.updateOne(
      { _id: upload.uploadId },
      { $set: { accessStatus: 'Restricted' } },
    );
    await api.get(publicUrl).expect(404);
    assert.deepEqual((await api.get(search).expect(200)).body.items, []);
    await uploads.updateOne(
      { _id: upload.uploadId },
      { $set: { accessStatus: 'Active' } },
    );
    await api.get(publicUrl).expect(200);

    const workingResponse = await api
      .patch(`/api/admin/v1/materials/${initial.id}`)
      .auth(author.token, { type: 'bearer' })
      .set('If-Match', publishedResponse.headers.etag as string)
      .send({
        title: 'Нова непубликувана редакция',
        changeSummary: 'Подготвена следваща версия.',
      })
      .expect(200);
    const working = workingResponse.body as MaterialResponse;
    assert.equal(working.version, 6);
    assert.equal(working.workingRevisionNumber, 3);
    assert.equal(working.publishedRevisionNumber, 2);
    assert.equal(working.workingStatus, 'InReview');
    const stillPublished = await api.get(publicUrl).expect(200);
    assert.equal(stillPublished.body.content.title, update.title);

    const restoredResponse = await api
      .post(`/api/admin/v1/materials/${initial.id}/revision-restorations`)
      .auth(reviewer.token, { type: 'bearer' })
      .send({
        revisionNumber: 2,
        expectedVersion: 6,
        reason: 'Връщане към проверената публикувана редакция.',
      })
      .expect(200);
    const restored = restoredResponse.body as MaterialResponse;
    assert.equal(restored.version, 7);
    assert.equal(restored.workingRevisionNumber, 4);
    assert.equal(restored.draft.title, update.title);

    const archived = await transition(
      reviewer.token,
      'Archive',
      7,
      'Временно архивиране за редакционна проверка.',
    ).expect(200);
    assert.equal((archived.body as MaterialResponse).status, 'Archived');
    await api.get(publicUrl).expect(404);
    const unarchived = await transition(
      reviewer.token,
      'RestoreFromArchive',
      8,
      'Редакционната проверка приключи.',
    ).expect(200);
    assert.equal((unarchived.body as MaterialResponse).version, 9);
    assert.equal(
      (unarchived.body as MaterialResponse).workingRevisionNumber,
      5,
    );

    await transition(reviewer.token, 'Publish', 9).expect(200);
    await api.get(publicUrl).expect(200);
    assert.deepEqual((await api.get(search).expect(200)).body.items, []);
    staleHits = [
      { _id: initial.id, _source: { revision: 5 }, sort: [1, initial.id] },
    ];
    assert.equal(
      (await api.get(search).expect(200)).body.items[0].id,
      initial.id,
    );
    const withdrawn = await transition(
      reviewer.token,
      'Withdraw',
      10,
      'Материалът се изтегля за допълнителна проверка.',
    ).expect(200);
    const finalMaterial = withdrawn.body as MaterialResponse;
    assert.equal(finalMaterial.status, 'Withdrawn');
    assert.equal(finalMaterial.version, 11);
    const updatedSitemap = await api
      .get('/api/v1/archive/sitemap.xml')
      .expect(200);
    assert(
      !updatedSitemap.text.includes('/materials/' + published.slug + '</loc>'),
    );

    await api.get(publicUrl).expect(404);
    assert.deepEqual((await api.get(search).expect(200)).body.items, []);
    staleHits = undefined;
    for (
      let attempt = 0;
      attempt < 50 && indexed.get(initial.id)?.document.visible !== false;
      attempt++
    ) {
      await delay(150);
    }
    assert.deepEqual(indexed.get(initial.id)?.document, {
      id: initial.id,
      visible: false,
    });
    const metrics = await api
      .get('/api/admin/v1/search/metrics')
      .auth(admin.token, { type: 'bearer' })
      .expect(200);
    assert.equal(metrics.body.enabled, true);
    assert(metrics.body.lastProjectedAtUtc);

    const finalRevisions = await api
      .get(`/api/admin/v1/materials/${initial.id}/revisions`)
      .auth(author.token, { type: 'bearer' })
      .expect(200);
    assert.deepEqual(
      (finalRevisions.body.items as { revisionNumber: number }[]).map(
        (item) => item.revisionNumber,
      ),
      [5, 4, 3, 2, 1],
    );
    const restoredRevision = await api
      .get(`/api/admin/v1/materials/${initial.id}/revisions/4`)
      .auth(author.token, { type: 'bearer' })
      .expect(200);
    assert.equal(restoredRevision.body.restoredFromRevisionNumber, 2);

    const auditCount = await db
      .db()
      .collection('auditEvents')
      .countDocuments({ targetId: initial.id });
    const outboxCount = await db
      .db()
      .collection('outboxEvents')
      .countDocuments({ aggregateId: initial.id });
    assert.equal(auditCount, finalMaterial.version);
    assert.equal(outboxCount, finalMaterial.version);
  });

  void it('should let users resume owned drafts, receive corrections and bookmark public materials', async () => {
    const email = `${randomUUID()}@example.test`;
    await register(email);
    await confirm(email);
    const author = await login(email);
    const reviewer = await createEditor();
    const root = '/api/v1/author/materials';
    const saved = '/api/v1/account/saved-materials';
    await api.get(root).expect(401);
    await api
      .get('/api/admin/v1/materials')
      .auth(author.token, { type: 'bearer' })
      .expect(403);
    const initial = await api
      .get(root)
      .auth(author.token, { type: 'bearer' })
      .expect(200);
    assert.deepEqual(initial.body.items, []);

    const created = await api
      .post(root)
      .auth(author.token, { type: 'bearer' })
      .send({ type: 'Story', language: 'bg', title: 'Спомен от фабриката' })
      .expect(201);
    const id = (created.body as MaterialResponse).id;
    const detail = `${root}/${id}`;
    const editorTransition = (
      action: string,
      expectedVersion: number,
      reason?: string,
    ) =>
      api
        .post(`/api/admin/v1/materials/${id}/transitions`)
        .auth(reviewer.token, { type: 'bearer' })
        .send({ action, expectedVersion, reason });
    const submit = (
      expectedVersion: number,
      youtubePublicationAllowed?: boolean,
    ) =>
      api
        .post(`${detail}/submissions`)
        .auth(author.token, { type: 'bearer' })
        .send({ expectedVersion, youtubePublicationAllowed });
    await api.get(detail).auth(reviewer.token, { type: 'bearer' }).expect(404);
    await api
      .put(`${saved}/${id}`)
      .auth(author.token, { type: 'bearer' })
      .expect(404);
    const incomplete = await submit(1, false).expect(422);
    assert.equal(incomplete.body.code, 'submission_incomplete');

    const categoryId = randomUUID();
    const topicId = randomUUID();
    const sourceId = randomUUID();
    for (const item of [
      {
        kind: 'categories',
        _id: categoryId,
        name: 'Индустрия',
        status: 'Approved',
        isVisible: true,
      },
      {
        kind: 'categories',
        _id: randomUUID(),
        name: 'Индустрия - скрито',
        status: 'Hidden',
        isVisible: false,
      },
      { kind: 'topics', _id: topicId, name: 'Фабрики', status: 'Published' },
      {
        kind: 'sources',
        _id: sourceId,
        title: 'Личен архив',
        status: 'Active',
      },
    ]) {
      await db
        .db()
        .collection<typeof item & { slug: string }>(item.kind)
        .insertOne({ ...item, slug: `author-test-${item._id}` });
    }
    const available = await api
      .get('/api/v1/author/catalog-options/categoryIds')
      .query({ q: 'Индустрия' })
      .auth(author.token, { type: 'bearer' })
      .expect(200);
    assert.deepEqual(available.body.items, [
      { id: categoryId, label: 'Индустрия' },
    ]);

    const blocks = [
      {
        id: randomUUID(),
        type: 'Paragraph',
        text: 'Работихме заедно през 1978 година.',
      },
    ];
    const draft = {
      blocks,
      categoryIds: [categoryId],
      topicIds: [topicId],
      sourceIds: [sourceId],
      rights: {
        publicDisplayAllowed: true,
        statement: 'Авторски спомен с право за публично показване.',
      },
    };
    const update = () =>
      api
        .patch(detail)
        .auth(author.token, { type: 'bearer' })
        .set('If-Match', String(created.headers.etag))
        .send(draft);
    assert.deepEqual(
      (await Promise.all([update(), update()]))
        .map(({ status }) => status)
        .sort(),
      [200, 412],
    );
    const reloaded = await api
      .get(detail)
      .auth(author.token, { type: 'bearer' })
      .expect(200);
    assert.deepEqual(reloaded.body.draft.blocks, blocks);
    await api
      .post(`${detail}/submissions`)
      .auth(author.token, { type: 'bearer' })
      .send({ expectedVersion: 2, youtubePublicationAllowed: 'true' })
      .expect(422);
    await api
      .post(`${detail}/submissions`)
      .auth(reviewer.token, { type: 'bearer' })
      .send({ expectedVersion: 2, youtubePublicationAllowed: true })
      .expect(404);
    const firstSubmission = await submit(2, true).expect(200);
    const firstConsent = firstSubmission.body
      .youtubePublicationConsent as YoutubePublicationConsent;
    assert.equal(firstConsent.allowed, true);
    assert.equal(firstConsent.revisionNumber, 2);
    assert.equal(firstConsent.textVersion, 1);
    assert(Number.isFinite(Date.parse(firstConsent.recordedAtUtc)));
    const queue = await api
      .get('/api/admin/v1/materials')
      .query({ workingStatus: 'Submitted', type: 'Story' })
      .auth(reviewer.token, { type: 'bearer' })
      .expect(200);
    const queued = (
      queue.body.items as Array<{
        id: string;
        workingStatus: string;
        type: string;
      }>
    ).find((item) => item.id === id);
    assert.equal(queued?.workingStatus, 'Submitted');
    assert.equal(queued?.type, 'Story');
    const differentStage = await api
      .get('/api/admin/v1/materials')
      .query({ workingStatus: 'ChangesRequested' })
      .auth(reviewer.token, { type: 'bearer' })
      .expect(200);
    assert.equal(
      (differentStage.body.items as { id: string }[]).some(
        (item) => item.id === id,
      ),
      false,
    );
    await api.get(detail).auth(reviewer.token, { type: 'bearer' }).expect(404);
    await api
      .patch(detail)
      .auth(author.token, { type: 'bearer' })
      .set('If-Match', `"material-${id}-v3"`)
      .send(draft)
      .expect(409);
    await editorTransition('StartReview', 3).expect(200);
    await editorTransition(
      'RequestChanges',
      4,
      'Потвърди условията за използване на материала.',
    ).expect(200);
    // A legacy client can resubmit the same revision without granting permission.
    const legacy = await submit(5).expect(200);
    assert.equal(legacy.body.youtubePublicationConsent, undefined);
    const reviewed = await editorTransition('StartReview', 6).expect(200);
    assert.equal(reviewed.body.youtubePublicationConsent, undefined);
    await editorTransition(
      'RequestChanges',
      7,
      'Уточни името на фабриката.',
    ).expect(200);
    const feedback = await api
      .get(detail)
      .auth(author.token, { type: 'bearer' })
      .expect(200);
    assert.equal(feedback.body.workingStatus, 'ChangesRequested');
    assert.equal(feedback.body.correctionNote, 'Уточни името на фабриката.');
    const corrected = await api
      .patch(detail)
      .auth(author.token, { type: 'bearer' })
      .set('If-Match', String(feedback.headers.etag))
      .send({ title: 'Спомен от фабрика Берое' })
      .expect(200);
    const resubmitted = await submit(
      (corrected.body as MaterialResponse).version,
      false,
    ).expect(200);
    assert.equal(resubmitted.body.correctionNote, undefined);
    const secondConsent = resubmitted.body
      .youtubePublicationConsent as YoutubePublicationConsent;
    assert.equal(secondConsent.allowed, false);
    assert.equal(secondConsent.revisionNumber, 3);
    const editorDetail = await api
      .get(`/api/admin/v1/materials/${id}`)
      .auth(reviewer.token, { type: 'bearer' })
      .expect(200);
    assert.deepEqual(
      editorDetail.body.youtubePublicationConsent,
      secondConsent,
    );
    const history = await db
      .db()
      .collection('auditEvents')
      .find({ targetId: id, action: 'MaterialSubmitForReview' })
      .sort({ targetVersion: 1 })
      .toArray();
    assert.deepEqual(
      history.map((event) => event.metadata?.youtubePublicationConsent),
      [firstConsent, undefined, secondConsent],
    );
    await editorTransition('StartReview', 10).expect(200);
    await editorTransition('Publish', 11).expect(200);
    const publicMaterial = await api
      .get(`/api/v1/materials/${created.body.slug}`)
      .expect(200);
    assert.deepEqual(publicMaterial.body.content.blocks, blocks);
    assert.equal(publicMaterial.body.youtubePublicationConsent, undefined);

    const bookmark = () =>
      api
        .put(`${saved}/${id}`)
        .auth(author.token, { type: 'bearer' })
        .expect(204);
    await Promise.all([bookmark(), bookmark()]);
    const bookmarks = await api
      .get(saved)
      .auth(author.token, { type: 'bearer' })
      .expect(200);
    assert.equal(bookmarks.body.items.length, 1);
    assert.equal(bookmarks.body.items[0].title, 'Спомен от фабрика Берое');
    const otherBookmarks = await api
      .get(saved)
      .auth(reviewer.token, { type: 'bearer' })
      .expect(200);
    assert.deepEqual(otherBookmarks.body.items, []);
    await editorTransition(
      'Withdraw',
      12,
      'Допълнителна редакционна проверка.',
    ).expect(200);
    assert.deepEqual(
      (await api.get(saved).auth(author.token, { type: 'bearer' }).expect(200))
        .body.items,
      [],
    );
    await api
      .delete(`${saved}/${id}`)
      .auth(author.token, { type: 'bearer' })
      .expect(204);
    assert.equal(
      await db
        .db()
        .collection('savedMaterials')
        .countDocuments({ materialId: id }),
      0,
    );
  });

  void it('should show live dashboard counts by role and protect audit journal reads', async () => {
    const admin = await createAdministrator();
    const editor = await createEditor();
    const database = db.db();
    const dashboard = '/api/admin/v1/dashboard';
    const journal = '/api/admin/v1/audit-events';
    const getAdmin = (path: string) =>
      api.get(path).auth(admin.token, { type: 'bearer' });
    await api.get(dashboard).expect(401);
    await api.get(journal).expect(401);
    await api.get(journal).auth(editor.token, { type: 'bearer' }).expect(403);

    const editorResponse = await api
      .get(dashboard)
      .auth(editor.token, { type: 'bearer' })
      .expect(200);
    assert(!('administrative' in editorResponse.body));
    assert.equal(
      editorResponse.body.submittedMaterials,
      await database
        .collection('materials')
        .countDocuments({ workingStatus: 'Submitted' }),
    );
    assert.equal(
      editorResponse.body.openModerationCases,
      await database
        .collection('moderationCases')
        .countDocuments({ status: 'Open' }),
    );
    assert.equal(
      editorResponse.body.restrictedMedia,
      await database
        .collection('mediaUploads')
        .countDocuments({ accessStatus: 'Restricted' }),
    );

    const sessions = database.collection('sessions');
    await sessions.updateOne(
      { accountId: admin.id },
      { $unset: { mfaVerifiedAt: 1 } },
    );
    assert.equal(
      (await getAdmin(journal).expect(403)).body.code,
      'mfa_required',
    );
    assert.equal(
      (await getAdmin(dashboard).expect(403)).body.code,
      'mfa_required',
    );
    await sessions.updateOne(
      { accountId: admin.id },
      { $set: { mfaVerifiedAt: new Date() } },
    );

    const eventIds = [uuidv7(), uuidv7()];
    const targetId = uuidv7();
    const operationId = uuidv7();
    const occurredAt = new Date();
    const events = database.collection<{ _id: string; [key: string]: unknown }>(
      'auditEvents',
    );
    const fromUtc = occurredAt.toISOString();
    const toUtc = new Date(occurredAt.getTime() + 1_000).toISOString();
    const contact = randomUUID() + '@example.test';
    const privateValue = randomUUID();
    await events.insertMany(
      eventIds.map((_id) => ({
        _id,
        occurredAt,
        action: 'AccountRoleChanged',
        actorId: admin.id,
        actorRole: 'Administrator',
        targetId,
        targetType: 'Account',
        targetVersion: 1,
        outcome: 'Succeeded',
        reason: 'Подкрепено от ' + contact,
        correlationId: 'audit-source-check',
        metadata: {
          operationId,
          role: 'Editor',
          previousRole: 'User',
          email: contact,
          nested: { privateValue },
        },
      })),
    );

    try {
      const dashboardResponse = await getAdmin(dashboard).expect(200);
      assert(dashboardResponse.body.administrative.auditEventsLast24Hours >= 2);
      assert.equal(
        typeof dashboardResponse.body.administrative.bannedAccounts,
        'number',
      );
      assert.equal(
        typeof dashboardResponse.body.administrative
          .failedPasswordResetsLast24Hours,
        'number',
      );
      const filters = {
        actorId: admin.id,
        targetId,
        action: 'AccountRoleChanged',
        targetType: 'Account',
        outcome: 'Succeeded',
        fromUtc,
        toUtc,
        limit: 1,
      };
      const first = await getAdmin(journal)
        .query(filters)
        .set('X-Correlation-ID', 'audit-list-check')
        .expect(200);
      assert.deepEqual(first.body.items, [
        {
          action: 'AccountRoleChanged',
          actorId: admin.id,
          actorRole: 'Administrator',
          id: eventIds[1],
          occurredAtUtc: fromUtc,
          outcome: 'Succeeded',
          targetId,
          targetType: 'Account',
        },
      ]);
      const cursor = first.body.nextCursor as string;
      assert.equal(typeof cursor, 'string');
      const second = await getAdmin(journal)
        .query({ ...filters, cursor })
        .expect(200);
      assert.equal(second.body.items[0].id, eventIds[0]);
      assert.equal(second.body.nextCursor, undefined);
      await getAdmin(journal)
        .query({ ...filters, cursor: cursor + 'a' })
        .expect(400);
      await getAdmin(journal)
        .query({ ...filters, outcome: 'Failed', cursor })
        .expect(400);
      await getAdmin(journal)
        .query({ ...filters, toUtc: fromUtc })
        .expect(400);
      await getAdmin(journal)
        .query({ fromUtc: '2026-02-31T00:00:00Z' })
        .expect(422);

      const path = journal + '/' + eventIds[0];
      await api.get(path).auth(editor.token, { type: 'bearer' }).expect(403);
      await getAdmin(journal + '/' + uuidv7()).expect(404);
      const detail = await getAdmin(path)
        .set('X-Correlation-ID', 'audit-detail-check')
        .expect('Cache-Control', 'private, no-store')
        .expect(200);
      assert.equal(detail.body.traceId, 'audit-source-check');
      assert.equal(detail.body.operationId, operationId);
      assert.equal(detail.body.reason, 'Подкрепено от [имейл]');
      assert.deepEqual(detail.body.changeSummary, [
        { field: 'previousRole', value: 'User' },
        { field: 'role', value: 'Editor' },
      ]);
      assert(!detail.text.includes(contact));
      assert(!detail.text.includes(privateValue));
      assert(!('metadata' in detail.body));
      const reads = database.collection('auditAccessEvents');
      assert(
        await reads.findOne({
          actorId: admin.id,
          action: 'Listed',
          traceId: 'audit-list-check',
        }),
      );
      assert(
        await reads.findOne({
          actorId: admin.id,
          action: 'Viewed',
          auditEventId: eventIds[0],
          traceId: 'audit-detail-check',
        }),
      );
      assert.equal(await reads.countDocuments({ actorId: editor.id }), 0);
    } finally {
      await events.deleteMany({ _id: { $in: eventIds } });
    }
  });

  void it('should edit public site settings with MFA, a strong ETag and one audit for competing writes', async () => {
    const admin = await createAdministrator();
    const editor = await createEditor();
    const settingsPath = '/api/admin/v1/site-settings';
    const publicPath = '/api/v1/site-settings';
    const adminGet = () =>
      api.get(settingsPath).auth(admin.token, { type: 'bearer' });
    const adminPut = (body: Record<string, unknown>, etag?: string) => {
      const request = api
        .put(settingsPath)
        .auth(admin.token, { type: 'bearer' });
      if (etag) request.set('If-Match', etag);
      return request.send(body);
    };
    const publicDefaults = await api.get(publicPath).expect(200);
    assert.equal(publicDefaults.body.siteName, 'България, която изгубихме');
    assert.deepEqual(publicDefaults.body.banners, []);
    assert.equal(publicDefaults.body.version, undefined);

    const initial = await adminGet().expect(200);
    const etag = initial.headers.etag as string;
    const body = {
      siteName: 'Обновен обществен архив',
      supportContact: 'archive@example.test',
      footerLinks: [{ label: 'Начало', url: '/' }],
      socialLinks: [
        { platform: 'YouTube', url: 'https://www.youtube.com/@archive' },
      ],
      banners: [
        {
          text: 'Изложба на архива',
          enabled: true,
          link: { label: 'Начало', url: '/' },
        },
        { text: 'Скрито съобщение', enabled: false },
      ],
      featuredMaterialIds: [] as string[],
      reason: 'Обновено е публичното представяне.',
    };

    await api.get(settingsPath).expect(401);
    await api
      .get(settingsPath)
      .auth(editor.token, { type: 'bearer' })
      .expect(403);
    await api
      .put(settingsPath)
      .auth(editor.token, { type: 'bearer' })
      .set('If-Match', etag)
      .send(body)
      .expect(403);
    const sessions = db.db().collection('sessions');
    await sessions.updateOne(
      { accountId: admin.id },
      { $unset: { mfaVerifiedAt: 1 } },
    );
    assert.equal(
      (await adminPut(body, etag).expect(403)).body.code,
      'mfa_required',
    );
    await sessions.updateOne(
      { accountId: admin.id },
      { $set: { mfaVerifiedAt: new Date() } },
    );
    await adminPut(body).expect(428);
    await adminPut(body, '*').expect(412);
    const invalidLink = await adminPut(
      {
        ...body,
        footerLinks: [{ label: 'Връзка', url: '//elsewhere.example' }],
      },
      etag,
    ).expect(422);
    assert.equal(invalidLink.body.code, 'site_link_invalid');
    await adminPut(
      { ...body, footerLinks: [[{ label: 'Връзка', url: '/' }]] },
      etag,
    ).expect(422);
    const invalidSocial = await adminPut(
      {
        ...body,
        socialLinks: [
          {
            platform: 'YouTube',
            url: 'https://youtube.com.elsewhere.example/@archive',
          },
        ],
      },
      etag,
    ).expect(422);
    assert.equal(invalidSocial.body.code, 'site_social_link_invalid');
    const unavailable = await adminPut(
      { ...body, featuredMaterialIds: [uuidv7()] },
      etag,
    ).expect(422);
    assert.equal(unavailable.body.code, 'featured_material_unavailable');

    const materialCall = (method: 'post' | 'patch', path: string) =>
      api[method]('/api/admin/v1/materials' + path).auth(editor.token, {
        type: 'bearer',
      });
    const material = await materialCall('post', '')
      .send({ type: 'Story', language: 'bg', title: 'Акцент от архива' })
      .expect(201);
    const identity = material.body as MaterialResponse;
    await materialCall('patch', '/' + identity.id)
      .set('If-Match', material.headers.etag as string)
      .send({
        body: 'Запис за публичния архив.',
        categoryIds: [randomUUID()],
        topicIds: [randomUUID()],
        sourceIds: [randomUUID()],
        rights: {
          publicDisplayAllowed: true,
          statement: 'Правата са проверени.',
        },
        changeSummary: 'Проверени данни и права.',
      })
      .expect(200);
    const transition = (
      action: string,
      expectedVersion: number,
      reason?: string,
    ) =>
      materialCall('post', '/' + identity.id + '/transitions').send({
        action,
        expectedVersion,
        ...(reason ? { reason } : {}),
      });
    await transition('SubmitForReview', 2).expect(200);
    await transition('StartReview', 3).expect(200);
    await transition('Publish', 4).expect(200);

    body.featuredMaterialIds = [identity.id];
    const requests = await Promise.all([
      adminPut({ ...body, version: 9999 }, etag).set(
        'X-Correlation-ID',
        'site-settings-write-a',
      ),
      adminPut({ ...body, version: 9999 }, etag).set(
        'X-Correlation-ID',
        'site-settings-write-b',
      ),
    ]);
    assert.deepEqual(
      requests.map((response) => response.status).sort(),
      [200, 412],
    );
    const [updated] = requests.filter((response) => response.status === 200);
    const nextEtag = updated.headers.etag as string;
    assert.notEqual(nextEtag, etag);
    assert.equal(updated.body.version, Number(initial.body.version) + 1);
    await adminPut(body, nextEtag).expect(200).expect('ETag', nextEtag);

    const publicSettings = await api.get(publicPath).expect(200);
    assert.equal(publicSettings.body.siteName, body.siteName);
    assert.equal(publicSettings.body.supportContact, body.supportContact);
    assert.deepEqual(publicSettings.body.banners, [body.banners[0]]);
    assert.deepEqual(publicSettings.body.featuredMaterials, [
      { id: identity.id, title: 'Акцент от архива', slug: identity.slug },
    ]);
    assert.equal(publicSettings.body.updatedAtUtc, undefined);
    assert.equal(publicSettings.body.reason, undefined);

    await transition(
      'Withdraw',
      5,
      'Материалът се оттегля за редакция.',
    ).expect(200);
    const withdrawn = await api.get(publicPath).expect(200);
    assert.deepEqual(withdrawn.body.featuredMaterials, []);
    assert.deepEqual((await adminGet().expect(200)).body.featuredMaterialIds, [
      identity.id,
    ]);

    const auditLog = await api
      .get('/api/admin/v1/audit-events')
      .auth(admin.token, { type: 'bearer' })
      .query({ targetType: 'SiteSettings' })
      .expect(200);
    assert.equal(auditLog.body.items.length, 1);
    const audit = auditLog.body.items[0] as {
      id: string;
      actorId: string;
      action: string;
    };
    assert.equal(audit.actorId, admin.id);
    assert.equal(audit.action, 'SiteSettingsUpdated');
    const auditDetail = await api
      .get('/api/admin/v1/audit-events/' + audit.id)
      .auth(admin.token, { type: 'bearer' })
      .expect(200);
    assert.equal(auditDetail.body.traceId, updated.headers['x-correlation-id']);
    assert.equal(auditDetail.body.reason, body.reason);
    assert.match(auditDetail.body.changeSummary[0].value as string, /siteName/);
    assert(!auditDetail.text.includes(body.supportContact));
  });

  void it('should scope gallery reads to editorial access, audit changes and revoke media grants', async () => {
    const owner = await createEditor();
    const viewer = await createEditor();
    const admin = await createAdministrator();
    const gallery = '/api/admin/v1/media-assets';
    const upload = await createUpload(owner.token, 256, {
      alternativeText: 'Градският архив през есента',
      rightsEvidence: 'Разрешение от носителя на правата.',
    });
    const id = upload.uploadId;
    const path = gallery + '/' + id;
    const claimed = await claimUpload(upload).expect(200);
    await completeUpload(upload, claimed.body.attemptId).expect(204);
    const uploads = db
      .db()
      .collection<{ _id: string; [key: string]: unknown }>('mediaUploads');
    await uploads.updateOne(
      { _id: id },
      {
        $set: {
          processingStatus: 'Ready',
          previewFileKey: createHash('sha256').update(id).digest('hex'),
          previewStorageLocationId: 'preview-fixture',
          previewLength: 256,
          previewContentType: 'image/png',
        },
      },
    );

    const get = (route: string, token = admin.token) =>
      api.get(route).auth(token, { type: 'bearer' });
    const preview = (token: string) =>
      api.post(path + '/preview-grants').auth(token, { type: 'bearer' });
    await api.get(gallery).expect(401);
    await get(path, viewer.token).expect(404);
    await preview(viewer.token).expect(404);
    const hidden = await get(gallery, viewer.token)
      .query({ q: id })
      .expect(200);
    assert.deepEqual(hidden.body.items, []);
    const owned = await get(gallery, owner.token)
      .query({
        q: 'архив през есента',
        type: 'Image',
        rightsStatus: 'Recorded',
      })
      .expect(200);
    assert.equal(owned.body.items[0].id, id);
    assert.equal(owned.body.items[0].rightsEvidence, undefined);

    const materialCall = (method: 'post' | 'patch', suffix: string) =>
      api[method]('/api/admin/v1/materials' + suffix).auth(owner.token, {
        type: 'bearer',
      });
    const created = await materialCall('post', '')
      .send({ type: 'Story', language: 'bg', title: 'Градски архив' })
      .expect(201);
    const material = created.body as MaterialResponse;
    await materialCall('patch', '/' + material.id)
      .set('If-Match', created.headers.etag as string)
      .send({
        body: 'Архивен преглед на града.',
        categoryIds: [randomUUID()],
        topicIds: [randomUUID()],
        sourceIds: [randomUUID()],
        rights: {
          publicDisplayAllowed: true,
          statement: 'Правата са потвърдени.',
        },
        mediaRefs: [{ mediaId: id, role: 'hero', order: 0 }],
        changeSummary: 'Добавена е архивната снимка.',
      })
      .expect(200);
    await get(path, viewer.token).expect(404);
    const transition = (action: string, expectedVersion: number) =>
      materialCall('post', '/' + material.id + '/transitions').send({
        action,
        expectedVersion,
      });
    await transition('SubmitForReview', 2).expect(200);
    await transition('StartReview', 3).expect(200);
    await transition('Publish', 4).expect(200);
    const published = '/api/v1/materials/' + material.slug;
    await api.get(published).expect(200);

    const visible = await get(path, viewer.token).expect(200);
    assert.equal(visible.body.canEdit, false);
    assert.equal(visible.body.restrictionAction, undefined);
    assert.equal(visible.body.fileKey, undefined);
    assert.equal(visible.body.accountId, undefined);
    assert.equal(visible.body.sha256, undefined);
    const scoped = await get(gallery, viewer.token)
      .query({ q: id })
      .expect(200);
    assert.deepEqual(
      scoped.body.items.map((item: { id: string }) => item.id),
      [id],
    );
    const usages = await get(path + '/usages', viewer.token).expect(200);
    assert.deepEqual(usages.body, {
      items: [
        { materialId: material.id, title: 'Градски архив', revisionNumber: 2 },
      ],
      total: 1,
    });
    const viewerPreview = await preview(viewer.token).expect(201);
    const galleryGrant = viewerPreview.body.grant as string;
    sensitiveSamples.push(galleryGrant);
    await authorizeRead(id, 'preview', galleryGrant).expect(200);
    await authorizeRead(id, 'original', galleryGrant).expect(403);

    const detail = await get(path).expect(200);
    const etag = detail.headers.etag as string;
    const patch = (token: string, tag: string) =>
      api
        .patch(path)
        .auth(token, { type: 'bearer' })
        .set('If-Match', tag)
        .send({
          creditLine: 'Градски фотоархив',
          reason: 'Уточнен е кредитът.',
        });
    await patch(viewer.token, visible.headers.etag as string).expect(403);
    const edited = await patch(admin.token, etag).expect(200);
    assert.equal(edited.body.creditLine, 'Градски фотоархив');
    await patch(admin.token, etag).expect(412);
    await authorizeRead(id, 'preview', galleryGrant).expect(403);

    const adminPreview = await preview(admin.token).expect(201);
    const adminGrant = adminPreview.body.grant as string;
    sensitiveSamples.push(adminGrant);
    await authorizeRead(id, 'preview', adminGrant).expect(200);
    const sessions = db.db().collection('sessions');
    await sessions.updateOne(
      { accountId: admin.id },
      { $unset: { mfaVerifiedAt: 1 } },
    );
    assert.equal(
      (await authorizeRead(id, 'preview', adminGrant).expect(403)).body.code,
      'mfa_required',
    );
    await sessions.updateOne(
      { accountId: admin.id },
      { $set: { mfaVerifiedAt: new Date() } },
    );

    const ownerGrant = await createReadGrant(owner.token, id, 'original');
    const key = randomUUID();
    const command = {
      action: 'Restrict',
      expectedVersion: edited.body.version,
      reason: 'Проверка на правата.',
    };
    const change = (
      token: string,
      idempotencyKey: string,
      body: Record<string, unknown>,
    ) =>
      api
        .post(path + '/access-restrictions')
        .auth(token, { type: 'bearer' })
        .set('Idempotency-Key', idempotencyKey)
        .set('X-Correlation-ID', 'media-restriction-check')
        .send(body);
    await change(owner.token, key, command).expect(403);
    const responses = await Promise.all([
      change(admin.token, key, command).expect(200),
      change(admin.token, key, command).expect(200),
    ]);
    assert.deepEqual(responses[0].body, responses[1].body);
    assert.equal(responses[0].body.accessStatus, 'Restricted');
    assert.equal(responses[0].body.previewAvailable, false);
    await change(admin.token, key, {
      ...command,
      reason: 'Различна причина.',
    }).expect(409);
    await authorizeRead(id, 'preview', adminGrant).expect(403);
    await authorizeRead(id, 'original', ownerGrant.grant).expect(403);
    await preview(admin.token).expect(403);
    await api.get(published).expect(404);
    const lifted = await change(admin.token, randomUUID(), {
      action: 'LiftRestriction',
      expectedVersion: responses[0].body.version,
      reason: 'Правата са потвърдени.',
    }).expect(200);
    assert.equal(lifted.body.accessStatus, 'Active');
    await api.get(published).expect(200);
    await authorizeRead(id, 'original', ownerGrant.grant).expect(403);
    const events = await get('/api/admin/v1/audit-events')
      .query({ targetId: id, targetType: 'Media' })
      .expect(200);
    assert.equal(events.body.items.length, 3);
    const restriction = events.body.items.find(
      (event: { action: string }) => event.action === 'MediaAccessRestricted',
    ) as { id: string };
    const audit = await get(
      '/api/admin/v1/audit-events/' + restriction.id,
    ).expect(200);
    assert.equal(audit.body.traceId, 'media-restriction-check');
    assert.equal(audit.body.reason, 'Проверка на правата.');
    assert.equal(audit.body.changeSummary[1].value, 'Restricted');
  });

  void it('should restrict the account directory and mask verified contact details', async () => {
    const admin = await createAdministrator();
    const editor = await createEditor();
    const another = await createEditor();
    const root = '/api/admin/v1/users';
    await api.get(root).expect(401);
    await api.get(root).auth(editor.token, { type: 'bearer' }).expect(403);
    await api
      .get(root + '/' + editor.id)
      .auth(editor.token, { type: 'bearer' })
      .expect(403);

    const sessions = db.db().collection('sessions');
    await sessions.updateOne(
      { accountId: admin.id },
      { $unset: { mfaVerifiedAt: 1 } },
    );
    const denied = await api
      .get(root)
      .query({ q: editor.email })
      .auth(admin.token, { type: 'bearer' })
      .expect(403);
    assert.equal(denied.body.code, 'mfa_required');
    assert.equal(denied.body.instance, root);
    assert(!denied.text.includes(editor.email));
    await sessions.updateOne(
      { accountId: admin.id },
      { $set: { mfaVerifiedAt: new Date() } },
    );

    const find = (query: Record<string, string | number>) =>
      api.get(root).query(query).auth(admin.token, { type: 'bearer' });
    const exact = await find({
      q: editor.email.toUpperCase(),
      role: 'Editor',
      status: 'Active',
    }).expect(200);
    assert.equal(exact.body.items.length, 1);
    assert.equal(exact.body.items[0].id, editor.id);
    assert(!exact.text.includes(editor.email));
    await find({ q: 'example.test' }).expect(400);

    const detail = await api
      .get(root + '/' + editor.id)
      .auth(admin.token, { type: 'bearer' })
      .expect(200);
    assert.equal(detail.body.mfaEnabled, false);
    assert.equal(
      detail.body.verifiedContactMasked,
      editor.email[0] + '***@e***',
    );
    assert.match(String(detail.headers['cache-control']), /no-store/);
    assert.doesNotMatch(
      detail.text,
      /passwordHash|mfaSecret|authVersion|example\.test/,
    );

    const filters = { role: 'Editor', status: 'Active', limit: 1 };
    const page = await find(filters).expect(200);
    const cursor = page.body.nextCursor as string;
    assert(cursor);
    const next = await find({ ...filters, cursor }).expect(200);
    assert.equal(page.body.items[0].id, another.id);
    assert.equal(next.body.items[0].id, editor.id);
    await find({ ...filters, status: 'Pending', cursor }).expect(400);
    const altered = cursor.slice(0, -1) + (cursor.endsWith('A') ? 'B' : 'A');
    await find({ ...filters, cursor: altered }).expect(400);
  });

  void it('should manage profiles and sanctions, revoke live sessions and send a traceable password reset', async () => {
    const admin = await createAdministrator();
    const otherAdmin = await createAdministrator();
    const email = randomUUID() + '@example.test';
    await register(email);
    await confirm(email);
    const first = await login(email);
    const me = await api
      .get(auth + '/me')
      .auth(first.token, { type: 'bearer' })
      .expect(200);
    const id = me.body.id as string;
    const root = '/api/admin/v1/users';
    const profile = root + '/' + id;
    const get = (url = profile, token = admin.token) =>
      api.get(url).auth(token, { type: 'bearer' });
    const post = (suffix: string, data: object, key = randomUUID()) =>
      api
        .post(profile + suffix)
        .auth(admin.token, { type: 'bearer' })
        .set('Idempotency-Key', key)
        .send(data);
    const rejects = async (tokens: Tokens) => {
      await get(auth + '/me', tokens.token).expect(401);
      await api
        .post(auth + '/refresh')
        .auth(tokens.refreshToken, { type: 'bearer' })
        .expect(401);
    };
    const version = async () =>
      (await get().expect(200)).body.version as number;
    const initial = await get().expect(200);
    const patch = () =>
      api.patch(profile).auth(admin.token, { type: 'bearer' }).send({
        displayName: 'Архивен редактор',
        bio: 'Поддържа архивни материали.',
      });
    await patch().expect(428);
    const edited = await patch()
      .set('If-Match', String(initial.headers.etag))
      .expect(200);
    assert.equal(edited.body.version, 2);
    assert.equal(edited.body.displayName, 'Архивен редактор');
    assert.equal(edited.body.bio, 'Поддържа архивни материали.');
    const own = await get(auth + '/me', first.token).expect(200);
    assert.equal(own.body.displayName, edited.body.displayName);
    assert.equal(own.body.bio, edited.body.bio);
    await patch().set('If-Match', String(initial.headers.etag)).expect(412);

    await post('/role-changes', {
      role: 'Editor',
      expectedVersion: 2,
      reason: '   ',
    }).expect(422);
    const role = {
      role: 'Editor',
      expectedVersion: 2,
      reason: 'Одобрена редакторска роля.',
    };
    await api
      .post(profile + '/role-changes')
      .auth(admin.token, { type: 'bearer' })
      .send(role)
      .expect(400);
    const roleKey = randomUUID();
    const changed = await post('/role-changes', role, roleKey).expect(200);
    assert.equal(changed.body.role, 'Editor');
    assert.deepEqual(
      (await post('/role-changes', role, roleKey).expect(200)).body,
      changed.body,
    );
    assert.equal(
      (
        await post(
          '/role-changes',
          { ...role, reason: 'Друга причина.' },
          roleKey,
        ).expect(409)
      ).body.code,
      'idempotency_key_reused',
    );
    await rejects(first);
    const editor = await login(email);
    const timedVersion = await version();
    const reason = 'Временна санкция при проверка.';
    await post('/sanctions', {
      expectedVersion: timedVersion,
      reason,
      expiresAtUtc: '2020-01-01T00:00:00Z',
    }).expect(422);
    await post('/sanctions', { expectedVersion: timedVersion, reason }).expect(
      422,
    );
    const timed = {
      expectedVersion: timedVersion,
      reason,
      expiresAtUtc: new Date(Date.now() + 60_000).toISOString(),
    };
    const banKey = randomUUID();
    const [issued, repeated] = await Promise.all([
      post('/sanctions', timed, banKey).expect(201),
      post('/sanctions', timed, banKey).expect(201),
    ]);
    assert.deepEqual(issued.body, repeated.body);
    const sanctionId = issued.body.id as string;
    assert.equal(issued.headers.location, profile + '/sanctions/' + sanctionId);
    assert.equal((await get().expect(200)).body.status, 'Banned');
    const filtered = await api
      .get(root)
      .query({ status: 'Banned', q: email })
      .auth(admin.token, { type: 'bearer' })
      .expect(200);
    assert.equal(filtered.body.items[0].id, id);
    await rejects(editor);
    await api
      .post(auth + '/email/login')
      .set('X-Forwarded-For', authClientIp(email))
      .send({ email, password: details.password })
      .expect(422);

    // Move just this synthetic fixture past its expiry without waiting on CI clocks.
    const past = new Date('2020-01-01T00:00:00Z');
    await db
      .db()
      .collection<{ _id: string }>('users')
      .updateOne({ _id: id }, { $set: { 'activeSanction.expiresAt': past } });
    await db
      .db()
      .collection<{ _id: string }>('accountSanctions')
      .updateOne({ _id: sanctionId }, { $set: { expiresAt: past } });
    const afterExpiry = await get().expect(200);
    assert.equal(afterExpiry.body.status, 'Active');
    assert.equal(afterExpiry.body.activeSanction, undefined);
    await rejects(editor);
    const afterExpiryTokens = await login(email);
    const permanent = await post('/sanctions', {
      expectedVersion: afterExpiry.body.version as number,
      reason: 'Наложена е безсрочна санкция.',
      expiresAtUtc: null,
    }).expect(201);
    assert.equal(permanent.body.expiresAtUtc, null);
    await rejects(afterExpiryTokens);
    const revokeUrl = '/sanctions/' + (permanent.body.id as string) + '/revoke';
    const revokedBan = await post(revokeUrl, {
      expectedVersion: await version(),
      reason: 'Проверката приключи.',
    }).expect(200);
    assert.equal(revokedBan.body.status, 'Active');
    const history = await api
      .get(profile + '/sanctions')
      .query({ limit: 1 })
      .auth(admin.token, { type: 'bearer' })
      .expect(200);
    assert.equal(history.body.items[0].revokeReason, 'Проверката приключи.');
    const historyCursor = history.body.nextCursor as string;
    assert(historyCursor);
    const older = await api
      .get(profile + '/sanctions')
      .query({ cursor: historyCursor })
      .auth(admin.token, { type: 'bearer' })
      .expect(200);
    assert.equal(older.body.items[0].id, sanctionId);
    await get(root + '/' + admin.id + '/sanctions/' + sanctionId).expect(404);

    const active = await login(email);
    const revoke = {
      expectedVersion: await version(),
      reason: 'Принудителен край на сесиите.',
    };
    await post('/session-revocations', revoke).expect(204);
    await rejects(active);
    await post('/session-revocations', revoke).expect(409);

    const reset = {
      expectedVersion: await version(),
      reason: 'Заявено възстановяване на достъп.',
    };
    const resetKey = randomUUID();
    const response = await post('/password-reset-requests', reset, resetKey)
      .set('X-Correlation-ID', 'admin-reset-acceptance')
      .expect(202);
    const operationId = response.body.operationId as string;
    const operationUrl = response.body.statusUrl as string;
    assert.equal(response.headers.location, operationUrl);
    assert.deepEqual(
      (await post('/password-reset-requests', reset, resetKey).expect(202))
        .body,
      response.body,
    );
    const operation = await get(operationUrl).expect(200);
    assert.equal(operation.body.status, 'Succeeded');
    assert.equal(operation.body.traceId, 'admin-reset-acceptance');
    await get(operationUrl, otherAdmin.token).expect(404);
    const hash = await mailHash(email, '/password-change');
    const audit = db.db().collection('auditEvents');
    const events = await audit
      .find({ targetId: id, 'metadata.operationId': operationId })
      .toArray();
    assert.deepEqual(events.map((event) => event.action).sort(), [
      'AccountPasswordResetDispatched',
      'AccountPasswordResetRequested',
    ]);
    const outbox = await db
      .db()
      .collection('outboxEvents')
      .findOne({ 'payload.operationId': operationId });
    assert(outbox);
    const persisted = JSON.stringify([
      events,
      outbox,
      response.body,
      operation.body,
    ]);
    assert(!persisted.includes(hash));
    assert(!persisted.includes(email));
    assert.equal(
      await audit.countDocuments({
        targetId: id,
        action: 'AccountSanctionIssued',
      }),
      2,
    );
    const password = randomCredential('ManagedReset');
    for (let attempt = 0; attempt < 2; attempt++) {
      await post('/password-reset-requests', {
        ...reset,
        expectedVersion: await version(),
      }).expect(202);
    }
    const limited = await post('/password-reset-requests', {
      ...reset,
      expectedVersion: await version(),
    }).expect(429);
    assert.equal(limited.body.code, 'password_reset_rate_limited');
    assert.equal(limited.headers['retry-after'], '3600');
    sensitiveSamples.push(password, hash);
    await api
      .post(auth + '/reset/password')
      .send({ hash, password })
      .expect(204);
    await api
      .post(auth + '/reset/password')
      .send({ hash, password })
      .expect(422);
    await login(email, password);
  });

  void it('should switch checked SFTP profiles atomically and preserve already reserved uploads', async () => {
    const admin = await createAdministrator();
    const editor = await createEditor();
    const root = '/api/admin/v1/storage-locations';
    const profiles = '/api/admin/v1/storage-connection-profiles';
    const get = (path: string, token = admin.token) =>
      api.get(path).auth(token, { type: 'bearer' });
    const post = (path: string, body: object, key: string = randomUUID()) =>
      api
        .post(path)
        .auth(admin.token, { type: 'bearer' })
        .set('Idempotency-Key', key)
        .send(body);
    const draft = async (profileId: string) => {
      const result = await post(root, { label: profileId, profileId }).expect(
        201,
      );
      return result.body as {
        id: string;
        version: number;
        routingVersion: number;
      };
    };
    const detail = async (id: string) => {
      const response = await get(root + '/' + id).expect(200);
      return response.body as {
        id: string;
        version: number;
        routingVersion: number;
        status: string;
        profileId: string;
      };
    };
    const probe = (id: string, version: number, key?: string) =>
      post(
        root + '/' + id + '/connection-checks',
        { expectedVersion: version },
        key,
      );
    const activate = (
      location: Awaited<ReturnType<typeof detail>>,
      key?: string,
    ) =>
      post(
        root + '/' + location.id + '/transitions',
        {
          action: 'ActivateForNewWrites',
          expectedVersion: location.version,
          expectedRoutingVersion: location.routingVersion,
          reason: 'Проверка на маршрутизацията',
        },
        key,
      );

    await api.get(root).expect(401);
    await get(root, editor.token).expect(403);
    await get(profiles, editor.token).expect(403);
    const safeProfiles = await get(profiles).expect(200);
    assert.deepEqual(safeProfiles.body.items[0], {
      id: 'archive',
      label: 'archive',
    });
    assert.equal(safeProfiles.body.items.length, 5);
    const before = await get(root)
      .query({ status: 'ActiveForNewWrites' })
      .expect(200);
    assert.equal(before.body.items[0].profileId, 'archive');
    const legacyId = before.body.items[0].id as string;
    const originalUpload = await createUpload(editor.token);

    const missing = await post(root, {
      label: 'Непознато',
      profileId: 'unknown',
    }).expect(422);
    assert.equal(missing.body.code, 'storage_profile_unknown');
    const draftPayload = { label: 'Второ хранилище', profileId: 'secondary' };
    const createKey = randomUUID();
    const created = await post(root, draftPayload, createKey).expect(201);
    const secondary = await detail(created.body.id as string);
    assert.equal(created.headers.location, root + '/' + secondary.id);
    assert.equal(
      (await post(root, draftPayload, createKey).expect(201)).body.id,
      secondary.id,
    );
    await post(
      root,
      { ...draftPayload, label: 'Друг етикет' },
      createKey,
    ).expect(409);
    assert.equal(
      (await activate(secondary).expect(409)).body.code,
      'storage_not_ready',
    );

    const denied = await draft('denied');
    const deniedHealth = await probe(denied.id, denied.version).expect(200);
    assert.equal(deniedHealth.body.status, 'Denied');
    assert.equal(deniedHealth.body.capacityBytes, null);
    const offline = await draft('offline');
    assert.equal(
      (await probe(offline.id, offline.version).expect(200)).body.status,
      'Unavailable',
    );

    const checkKey = randomUUID();
    const result = await probe(
      secondary.id,
      secondary.version,
      checkKey,
    ).expect(200);
    assert.equal(result.body.status, 'Healthy');
    assert.deepEqual(
      (await probe(secondary.id, secondary.version, checkKey).expect(200)).body,
      result.body,
    );
    assert.equal(storageProbes.filter((id) => id === 'secondary').length, 1);

    const spare = await draft('spare');
    await probe(spare.id, spare.version).expect(200);
    const candidates = await Promise.all([
      detail(secondary.id),
      detail(spare.id),
    ]);
    const switchKeys = [randomUUID(), randomUUID()];
    const attempts = await Promise.all(
      candidates.map((candidate, index) =>
        activate(candidate, switchKeys[index]),
      ),
    );
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 409]);
    const winIndex = attempts.findIndex(({ status }) => status === 200);
    const winner = candidates[winIndex];
    assert.equal(attempts[1 - winIndex].body.code, 'routing_version_conflict');
    assert.deepEqual(
      (await activate(winner, switchKeys[winIndex]).expect(200)).body,
      attempts[winIndex].body,
    );
    assert.equal((await detail(legacyId)).status, 'ReadOnly');

    const newUpload = await createUpload(editor.token);
    const oldClaim = await claimUpload(originalUpload).expect(200);
    const newClaim = await claimUpload(newUpload).expect(200);
    assert.equal(oldClaim.body.object.storageLocationId, 'archive');
    assert.equal(newClaim.body.object.storageLocationId, winner.profileId);
    const events = await get('/api/admin/v1/audit-events')
      .query({ targetId: winner.id, action: 'StorageRoutingChanged' })
      .expect(200);
    assert.equal(events.body.items.length, 1);
    assert.equal(events.body.items[0].targetType, 'StorageLocation');
  });

  void it('should preserve job attempts and accept only one versioned retry', async () => {
    const admin = await createAdministrator();
    const editor = await createEditor();
    const jobRoot = '/api/admin/v1/jobs';
    const getJob = (id: string, token = admin.token) =>
      api.get(jobRoot + '/' + id).auth(token, { type: 'bearer' });

    const upload = await createUpload(editor.token, 128, {}, 'ops-test-upload');
    const claim = await claimUpload(upload).expect(200);
    await completeUpload(upload, claim.body.attemptId).expect(204);
    await db
      .db()
      .collection<UploadRecord>('mediaUploads')
      .updateMany(
        {
          _id: { $ne: upload.uploadId },
          status: 'Completed',
          processingStatus: 'Pending',
        },
        { $set: { processingStatus: 'Failed' } },
      );

    const workerId = randomUUID();
    const lease = () =>
      api
        .post('/internal/media/v1/inspections/lease')
        .auth(mediaServiceToken, { type: 'bearer' })
        .send({ workerId });
    const attempt = (await lease().expect(200)).body;
    assert.equal(attempt.jobId, upload.uploadId);
    await completeInspection(upload.uploadId, {
      attemptId: attempt.attemptId,
      outcome: 'storage_unavailable',
    }).expect(204);
    await getJob(upload.uploadId, editor.token).expect(403);
    const failed = (await getJob(upload.uploadId).expect(200)).body;
    assert.equal(failed.canRetry, true);
    assert.equal(failed.traceId, 'ops-test-upload');
    assert.equal(failed.attemptCount, 1);
    assert.equal(failed.attempts[0].workerId, workerId);
    assert.equal(failed.attempts[0].outcome, 'storage_unavailable');

    const retry = (key: string, reason = 'Хранилището е достъпно') =>
      api
        .post(jobRoot + '/' + upload.uploadId + '/retries')
        .auth(admin.token, { type: 'bearer' })
        .set('Idempotency-Key', key)
        .set('X-Correlation-ID', 'ops-test-retry')
        .send({ expectedVersion: failed.version, reason });

    const key = randomUUID();
    const results = await Promise.all([
      retry(key).expect(202),
      retry(key).expect(202),
    ]);
    assert.deepEqual(results[0].body, results[1].body);
    assert.equal(results[0].headers.location, jobRoot + '/' + upload.uploadId);
    assert.equal(
      (await retry(key, 'Променена причина').expect(409)).body.code,
      'idempotency_key_reused',
    );
    assert.equal(
      (await retry(randomUUID()).expect(409)).body.code,
      'version_conflict',
    );

    const second = (await lease().expect(200)).body;
    assert.equal(second.jobId, upload.uploadId);
    assert.equal(second.traceId, 'ops-test-retry');
    assert.notEqual(second.attemptId, attempt.attemptId);
    await completeInspection(upload.uploadId, {
      attemptId: attempt.attemptId,
      outcome: 'storage_unavailable',
    }).expect(409);
    await completeInspection(upload.uploadId, {
      attemptId: second.attemptId,
      outcome: 'integrity_mismatch',
    }).expect(204);
    const finished = (await getJob(upload.uploadId).expect(200)).body;
    assert.equal(finished.canRetry, false);
    assert.equal(finished.attemptCount, 2);
    assert.equal(finished.lastRetryTraceId, 'ops-test-retry');
    assert.deepEqual(
      finished.attempts.map(({ outcome }: { outcome: string }) => outcome),
      ['integrity_mismatch', 'storage_unavailable'],
    );
    await api
      .post(jobRoot + '/' + upload.uploadId + '/retries')
      .auth(admin.token, { type: 'bearer' })
      .set('Idempotency-Key', randomUUID())
      .send({ expectedVersion: finished.version, reason: 'Отказан опит' })
      .expect(409);
    const matching = await api
      .get(jobRoot)
      .auth(admin.token, { type: 'bearer' })
      .query({ type: 'MediaInspection', status: 'Failed' })
      .expect(200);
    assert(
      matching.body.items.some(
        (job: { id: string }) => job.id === upload.uploadId,
      ),
    );

    const audit = await api
      .get('/api/admin/v1/audit-events')
      .auth(admin.token, { type: 'bearer' })
      .query({ targetId: upload.uploadId, action: 'MediaInspectionRetried' })
      .expect(200);
    assert.equal(audit.body.items.length, 1);
    const summary = await api
      .get('/api/admin/v1/operations-summary')
      .auth(admin.token, { type: 'bearer' })
      .expect(200);
    assert(
      summary.body.workers.some(
        (worker: { id: string; online: boolean }) =>
          worker.id === workerId && worker.online,
      ),
    );
    assert(
      summary.body.alerts.some(
        (alert: { code: string }) => alert.code === 'job_failed',
      ),
    );
  });

  void it('should authenticate backup reports and preserve verification, restore and alert state', async () => {
    const admin = await createAdministrator();
    const backups = '/internal/operations/v1/backups/';
    const alerts = '/internal/operations/v1/alerts';
    const scope = 'SftpOriginals';
    const locations = await api
      .get('/api/admin/v1/storage-locations')
      .auth(admin.token, { type: 'bearer' })
      .query({ status: 'ActiveForNewWrites' })
      .expect(200);
    const storageLocationId = locations.body.items[0].id as string;
    const id = uuidv7();
    const startedAtUtc = new Date(Date.now() - 48 * 60 * 60_000).toISOString();
    const finishedAtUtc = new Date(Date.now() - 47 * 60 * 60_000).toISOString();
    const verifiedAtUtc = new Date(Date.now() - 46 * 60 * 60_000).toISOString();
    const restoreTestedAtUtc = new Date(
      Date.now() - 45 * 60 * 60_000,
    ).toISOString();
    const running = {
      scope,
      storageLocationId,
      startedAtUtc,
      status: 'Running',
    };
    const report = (runId: string, body: object, token = backupReportToken) =>
      api
        .put(backups + runId)
        .auth(token, { type: 'bearer' })
        .send(body);

    await report(id, running, mediaServiceToken).expect(401);
    await api.get(alerts).auth(admin.token, { type: 'bearer' }).expect(401);
    await report(id, running).expect(200);
    const complete = {
      ...running,
      status: 'Succeeded',
      finishedAtUtc,
      verifiedAtUtc,
      restoreTestedAtUtc,
    };
    const recorded = await report(id, complete).expect(200);
    assert.equal(recorded.body.restoreTestedAtUtc, restoreTestedAtUtc);
    assert.deepEqual(
      (await report(id, running).expect(200)).body,
      recorded.body,
    );
    await report(id, {
      ...complete,
      status: 'Failed',
      verifiedAtUtc: undefined,
      restoreTestedAtUtc: undefined,
    }).expect(409);

    const alertReport = await api
      .get(alerts)
      .auth(backupReportToken, { type: 'bearer' })
      .expect(200);
    assert(
      alertReport.body.alerts.some(
        (alert: { code: string; target: string }) =>
          alert.code === 'backup_overdue' && alert.target === storageLocationId,
      ),
    );
    const copy = alertReport.body.backups.find(
      (item: { storageLocationId?: string }) =>
        item.storageLocationId === storageLocationId,
    );
    assert.equal(copy.lastVerificationAtUtc, verifiedAtUtc);
    assert.equal(copy.lastVerifiedRestoreAtUtc, restoreTestedAtUtc);
    const list = await api
      .get('/api/admin/v1/backups')
      .auth(admin.token, { type: 'bearer' })
      .query({ scope, status: 'Succeeded' })
      .expect(200);
    assert.equal(list.body.items[0].id, id);
    const health = await api
      .get('/api/admin/v1/storage-locations/' + storageLocationId + '/health')
      .auth(admin.token, { type: 'bearer' })
      .expect(200);
    assert.equal(health.body.lastSuccessfulBackupAtUtc, finishedAtUtc);
    assert.equal(health.body.lastVerifiedRestoreAtUtc, restoreTestedAtUtc);
  });

  void it('should keep an active administrator under concurrent sanctions and role changes', async () => {
    const first = await createAdministrator();
    const second = await createAdministrator();
    const users = db
      .db()
      .collection<{ _id: string; role: string; status: string }>('users');
    const excluded = {
      role: 'Administrator',
      _id: { $nin: [first.id, second.id] },
    };
    const existing = await users.find(excluded).toArray();
    await users.updateMany(excluded, { $set: { status: 'Disabled' } });
    const root = '/api/admin/v1/users/';
    const run = (token: string, path: string, action: object) =>
      api
        .post(root + path)
        .auth(token, { type: 'bearer' })
        .set('Idempotency-Key', randomUUID())
        .send({
          ...action,
          expectedVersion: 1,
          reason: 'Проверка на администраторския достъп.',
        });
    try {
      const sessions = db.db().collection('sessions');
      await sessions.updateOne(
        { accountId: first.id },
        { $set: { mfaVerifiedAt: new Date('2020-01-01T00:00:00Z') } },
      );
      const expired = await run(first.token, second.id + '/sanctions', {
        expiresAtUtc: null,
      }).expect(403);
      assert.equal(expired.body.code, 'mfa_required');
      await sessions.updateOne(
        { accountId: first.id },
        { $set: { mfaVerifiedAt: new Date() } },
      );
      const [ban, demotion] = await Promise.all([
        run(first.token, second.id + '/sanctions', { expiresAtUtc: null }),
        run(second.token, first.id + '/role-changes', { role: 'User' }),
      ]);
      const firstWon = ban.status === 201;
      assert.equal(firstWon || demotion.status === 200, true);
      assert([401, 403].includes(firstWon ? demotion.status : ban.status));
      const stillActive = firstWon ? first : second;
      await api
        .get('/api/admin/v1/me')
        .auth(stillActive.token, { type: 'bearer' })
        .expect(200);
      for (const [suffix, command] of [
        ['/sanctions', { expiresAtUtc: null }],
        ['/role-changes', { role: 'User' }],
      ] as const) {
        const denied = await run(
          stillActive.token,
          stillActive.id + suffix,
          command,
        ).expect(409);
        assert.equal(denied.body.code, 'last_active_admin');
      }
    } finally {
      for (const account of existing) {
        await users.updateOne(
          { _id: account._id },
          { $set: { status: account.status } },
        );
      }
    }
  });

  void it('should deduplicate anonymous reports and require an authorized decision to restore a material', async () => {
    const editor = await createEditor();
    const admin = await createAdministrator();
    const readerEmail = randomUUID() + '@example.test';
    await register(readerEmail);
    await confirm(readerEmail);
    const reader = await login(readerEmail);
    const materials = '/api/admin/v1/materials';
    const queue = '/api/admin/v1/moderation-cases';
    const title = 'Снимка на училището';
    const created = await api
      .post(materials)
      .auth(editor.token, { type: 'bearer' })
      .send({ type: 'Story', language: 'bg', title })
      .expect(201);
    const { id, slug } = created.body as MaterialResponse;
    const materialUrl = materials + '/' + id;
    const publicUrl = '/api/v1/materials/' + slug;
    await api
      .patch(materialUrl)
      .auth(editor.token, { type: 'bearer' })
      .set('If-Match', String(created.headers.etag))
      .send({
        body: 'Спомен за първия учебен ден.',
        categoryIds: [randomUUID()],
        topicIds: [randomUUID()],
        sourceIds: [randomUUID()],
        rights: {
          publicDisplayAllowed: true,
          statement: 'Авторът разрешава публичното показване.',
        },
      })
      .expect(200);
    const transition = (
      action: string,
      expectedVersion: number,
      reason?: string,
    ) =>
      api
        .post(materialUrl + '/transitions')
        .auth(editor.token, { type: 'bearer' })
        .send({ action, expectedVersion, reason });
    await transition('SubmitForReview', 2).expect(200);
    await transition('StartReview', 3).expect(200);
    await transition('Publish', 4).expect(200);
    await api.get(publicUrl).expect(200);

    const report = {
      reasonCode: 'Copyright',
      description:
        'Източникът е описан от reporter@example.test и +359 888 123 456',
      evidenceUrl:
        'https://archive.example.org/photo?email=reporter@example.test#contact',
    };
    const reportKey = randomUUID();
    const submit = (body = report, key = reportKey) =>
      api
        .post(publicUrl + '/reports')
        .set('Idempotency-Key', key)
        .send(body);
    for (const result of await Promise.all([submit(), submit()])) {
      assert.equal(result.status, 202);
      assert.equal(result.text, '');
    }
    await submit({ ...report, description: 'Друго описание' }).expect(409);
    await api.get(queue).expect(401);
    await api.get(queue).auth(reader.token, { type: 'bearer' }).expect(403);
    const list = await api
      .get(queue)
      .auth(editor.token, { type: 'bearer' })
      .query({ caseType: 'Rights', status: 'Open', priority: 'High' })
      .expect(200);
    const entry = (
      list.body.items as { id: string; targetId: string; reportCount: number }[]
    ).find((item) => item.targetId === id);
    assert(entry);
    assert.equal(entry.reportCount, 1);
    const detail = queue + '/' + entry.id;
    const reports = await api
      .get(detail + '/reports')
      .auth(editor.token, { type: 'bearer' })
      .expect(200);
    assert.equal(reports.body.items.length, 1);
    assert.equal(
      reports.body.items[0].evidenceUrl,
      'https://archive.example.org/photo',
    );
    assert.equal(reports.body.items[0].revisionNumber, 2);
    assert.equal(
      reports.body.items[0].description,
      'Източникът е описан от [скрит имейл] и [скрит номер]',
    );
    assert.doesNotMatch(
      reports.text,
      /reporter@example|888 123 456|payloadHash|requestHash/,
    );
    const open = await api
      .get(detail)
      .auth(editor.token, { type: 'bearer' })
      .expect(200);
    assert.deepEqual(open.body.allowedDecisions, []);
    const take = () =>
      api
        .patch(detail)
        .auth(editor.token, { type: 'bearer' })
        .set('If-Match', String(open.headers.etag))
        .send({ priority: 'High' });
    const taken = await take().expect(200);
    assert.equal(taken.body.assigneeId, editor.id);
    await take().expect(412);

    const withdraw = {
      decision: 'WithdrawMaterial',
      reason: 'Липсва доказателство за разрешение.',
      expectedVersion: taken.body.version as number,
      targetExpectedVersion: taken.body.target.version as number,
    };
    const decide = (token: string, body: typeof withdraw, key = randomUUID()) =>
      api
        .post(detail + '/decisions')
        .auth(token, { type: 'bearer' })
        .set('Idempotency-Key', key)
        .send(body);
    await decide(editor.token, {
      ...withdraw,
      targetExpectedVersion: 4,
    }).expect(409);
    const withdrawKey = randomUUID();
    const withdrawn = await decide(editor.token, withdraw, withdrawKey).expect(
      200,
    );
    assert.equal(withdrawn.body.target.status, 'Withdrawn');
    assert.equal(withdrawn.body.target.publicVisibility, false);
    await api.get(publicUrl).expect(404);
    await submit().expect(202);
    await submit(report, randomUUID()).expect(404);
    assert.equal(
      (await transition('Publish', 6).expect(409)).body.code,
      'moderation_hold',
    );
    assert.equal(
      (await transition('Archive', 6, 'Архивна проверка.').expect(409)).body
        .code,
      'moderation_hold',
    );

    const restore = {
      decision: 'RestoreMaterial',
      reason: 'Проверено е разрешение за показване.',
      expectedVersion: withdrawn.body.version as number,
      targetExpectedVersion: withdrawn.body.target.version as number,
    };
    await decide(editor.token, restore).expect(403);
    const sessions = db.db().collection('sessions');
    await sessions.updateOne(
      { accountId: admin.id },
      { $unset: { mfaVerifiedAt: 1 } },
    );
    assert.equal(
      (await decide(admin.token, restore).expect(403)).body.code,
      'mfa_required',
    );
    await sessions.updateOne(
      { accountId: admin.id },
      { $set: { mfaVerifiedAt: new Date() } },
    );
    const restored = await decide(admin.token, restore).expect(200);
    assert.equal(restored.body.target.status, 'Published');
    assert.equal(restored.body.withdrawal.reason, withdraw.reason);
    const publicResult = await api.get(publicUrl).expect(200);
    assert.equal(publicResult.body.content.title, title);
    assert.equal(publicResult.body.revisionNumber, 2);
    assert.deepEqual(
      (await decide(editor.token, withdraw, withdrawKey).expect(200)).body,
      withdrawn.body,
    );
    await decide(
      editor.token,
      { ...withdraw, reason: 'Променена причина' },
      withdrawKey,
    ).expect(409);

    const audit = db.db().collection('auditEvents');
    assert.equal(
      await audit.countDocuments({
        targetId: entry.id,
        action: 'ModerationWithdrawMaterial',
      }),
      1,
    );
    assert.equal(
      await audit.countDocuments({
        targetId: id,
        action: 'MaterialModerationWithdrawn',
        'metadata.moderationCaseId': entry.id,
      }),
      1,
    );
    assert.equal(
      await audit.countDocuments({
        targetId: id,
        action: 'MaterialModerationRestored',
        actorId: admin.id,
      }),
      1,
    );
    const outbox = db.db().collection('outboxEvents');
    assert.equal(
      await outbox.countDocuments({
        aggregateId: id,
        'payload.moderationCaseId': entry.id,
      }),
      2,
    );
  });

  void it(
    'should govern catalog proposals, hierarchies and canonical merges',
    { timeout: 60_000 },
    async () => {
      const editor = await createEditor();
      const administrator = await createAdministrator();
      const ordinaryEmail = `${randomUUID()}@example.test`;
      await register(ordinaryEmail);
      await confirm(ordinaryEmail);
      const ordinary = await login(ordinaryEmail);

      const createCatalog = (
        kind: string,
        body: Record<string, unknown>,
        token = editor.token,
      ) =>
        api
          .post(`/api/admin/v1/catalog/${kind}`)
          .auth(token, { type: 'bearer' })
          .send(body);
      const transitionCatalog = (
        kind: string,
        id: string,
        action: string,
        expectedVersion: number,
        reason?: string,
      ) =>
        api
          .post(`/api/admin/v1/catalog/${kind}/${id}/transitions`)
          .auth(editor.token, { type: 'bearer' })
          .send({ action, expectedVersion, ...(reason ? { reason } : {}) });

      await createCatalog(
        'topics',
        { name: 'Забранена тема', slug: `forbidden-${randomUUID()}` },
        ordinary.token,
      ).expect(403);

      const sourceTopicResponse = await createCatalog('topics', {
        name: 'Стара индустриална България',
        slug: 'stara-industrialna-bulgaria',
        summary: 'Истории за предприятията преди прехода.',
      }).expect(201);
      const sourceTopic = sourceTopicResponse.body as CatalogResponse;
      assert.equal(sourceTopic.status, 'Draft');
      assert.equal(
        sourceTopicResponse.headers.etag,
        `"catalog-${sourceTopic.id}-v1"`,
      );
      const noEtag = await api
        .patch(`/api/admin/v1/catalog/topics/${sourceTopic.id}`)
        .auth(editor.token, { type: 'bearer' })
        .send({ summary: 'Промяна без версия.' })
        .expect(428);
      assert.equal(noEtag.body.code, 'precondition_required');
      await transitionCatalog('topics', sourceTopic.id, 'Propose', 1).expect(
        200,
      );
      await transitionCatalog('topics', sourceTopic.id, 'Publish', 2).expect(
        200,
      );

      const targetTopicResponse = await createCatalog('topics', {
        name: 'Индустриалното наследство на България',
        slug: 'industrialno-nasledstvo',
        aliases: ['Промишлено наследство'],
        summary: 'Каноничната тема за индустриалната история.',
      }).expect(201);
      const targetTopic = targetTopicResponse.body as CatalogResponse;
      await transitionCatalog('topics', targetTopic.id, 'Propose', 1).expect(
        200,
      );
      await transitionCatalog('topics', targetTopic.id, 'Publish', 2).expect(
        200,
      );

      const linkedRevisionId = randomUUID();
      await db
        .db()
        .collection<{ _id: string; [key: string]: unknown }>(
          'materialRevisions',
        )
        .insertOne({
          _id: linkedRevisionId,
          materialId: randomUUID(),
          revisionNumber: 1,
          content: { topicIds: [sourceTopic.id] },
          createdAt: new Date(),
          updatedAt: new Date(),
        });

      const editorMerge = await api
        .post(`/api/admin/v1/catalog/topics/${sourceTopic.id}/merges`)
        .auth(editor.token, { type: 'bearer' })
        .send({
          targetId: targetTopic.id,
          expectedVersion: 3,
          targetExpectedVersion: 3,
          reason: 'Дублиращи се теми.',
        })
        .expect(403);
      assert.equal(
        editorMerge.body.code,
        'catalog_merge_requires_administrator',
      );

      const merged = await api
        .post(`/api/admin/v1/catalog/topics/${sourceTopic.id}/merges`)
        .auth(administrator.token, { type: 'bearer' })
        .set('X-Correlation-ID', `catalog-merge-${randomUUID()}`)
        .send({
          targetId: targetTopic.id,
          expectedVersion: 3,
          targetExpectedVersion: 3,
          reason: 'Обединяване към проверената канонична тема.',
        })
        .expect(202);
      assert.equal(merged.body.sourceId, sourceTopic.id);
      assert.equal(merged.body.targetId, targetTopic.id);

      const mergedSource = await api
        .get(`/api/admin/v1/catalog/topics/${sourceTopic.id}`)
        .auth(editor.token, { type: 'bearer' })
        .expect(200);
      assert.equal(mergedSource.body.status, 'Merged');
      assert.equal(mergedSource.body.canonicalId, targetTopic.id);
      const canonicalTarget = await api
        .get(`/api/admin/v1/catalog/topics/${targetTopic.id}`)
        .auth(editor.token, { type: 'bearer' })
        .expect(200);
      assert.equal(canonicalTarget.body.version, 4);
      assert(
        (canonicalTarget.body.fields.aliases as string[]).includes(
          'Стара индустриална България',
        ),
      );
      const oldPublic = await api
        .get('/api/v1/catalog/topics/stara-industrialna-bulgaria')
        .redirects(0)
        .expect(308);
      assert.equal(
        oldPublic.headers.location,
        '/api/v1/catalog/topics/industrialno-nasledstvo',
      );
      await api
        .get('/api/v1/catalog/topics/industrialno-nasledstvo')
        .expect(200);
      const linkedRevision = await db
        .db()
        .collection<{
          _id: string;
          content: { topicIds: string[] };
        }>('materialRevisions')
        .findOne({ _id: linkedRevisionId });
      assert.deepEqual(linkedRevision?.content.topicIds, [sourceTopic.id]);
      const mergeAudit = await db.db().collection('auditEvents').findOne({
        targetId: sourceTopic.id,
        action: 'CatalogMerged',
      });
      assert.equal(mergeAudit?.metadata?.targetId, targetTopic.id);
      assert.equal(
        await db.db().collection('outboxEvents').countDocuments({
          aggregateId: sourceTopic.id,
          aggregateVersion: 4,
        }),
        1,
      );

      const parentResponse = await createCatalog('categories', {
        name: 'Стопанство',
        slug: 'stopanstvo',
        isVisible: true,
      }).expect(201);
      const parent = parentResponse.body as CatalogResponse;
      const childResponse = await createCatalog('categories', {
        name: 'Промишленост',
        slug: 'promishlenost',
        parentId: parent.id,
        isVisible: true,
      }).expect(201);
      const child = childResponse.body as CatalogResponse;
      const cycle = await api
        .patch(`/api/admin/v1/catalog/categories/${parent.id}`)
        .auth(editor.token, { type: 'bearer' })
        .set('If-Match', `"catalog-${parent.id}-v1"`)
        .send({ parentId: child.id })
        .expect(422);
      assert.equal(cycle.body.code, 'catalog_hierarchy_cycle');
      await transitionCatalog('categories', parent.id, 'Approve', 1).expect(
        200,
      );

      const replacementResponse = await createCatalog('categories', {
        name: 'Икономика',
        slug: 'ikonomika',
        isVisible: true,
      }).expect(201);
      const replacement = replacementResponse.body as CatalogResponse;
      await transitionCatalog(
        'categories',
        replacement.id,
        'Approve',
        1,
      ).expect(200);
      await api
        .post(`/api/admin/v1/catalog/categories/${parent.id}/merges`)
        .auth(administrator.token, { type: 'bearer' })
        .send({
          targetId: replacement.id,
          expectedVersion: 2,
          targetExpectedVersion: 2,
          reason: 'Категорията е дубликат на икономика.',
        })
        .expect(202);
      const movedChild = await api
        .get(`/api/admin/v1/catalog/categories/${child.id}`)
        .auth(editor.token, { type: 'bearer' })
        .expect(200);
      assert.equal(movedChild.body.fields.parentId, replacement.id);
      await api
        .get('/api/v1/catalog/categories/stopanstvo')
        .redirects(0)
        .expect('Location', '/api/v1/catalog/categories/ikonomika')
        .expect(308);

      const institutionResponse = await createCatalog('archive-institutions', {
        name: 'Държавен архив – Стара Загора',
        slug: 'darzhaven-arhiv-stara-zagora',
        website: 'https://www.archives.government.bg/',
      }).expect(201);
      const institution = institutionResponse.body as CatalogResponse;
      const archivalSource = await createCatalog('sources', {
        title: 'Фонд на завод Берое',
        slug: 'fond-zavod-beroe',
        sourceType: 'ArchiveDocument',
        rights: {
          publicDisplayAllowed: true,
          statement: 'Разрешено цитиране с архивна сигнатура.',
        },
        verification: { status: 'Verified', note: 'Проверено на място.' },
        archiveInstitutionId: institution.id,
        archiveReference: {
          fund: 'Ф. 214',
          inventory: 'Оп. 3',
          archiveUnit: 'а.е. 18',
          pageOrFrame: 'л. 7',
        },
        originalInstitutionName: 'Окръжен държавен архив – Стара Загора',
      }).expect(201);
      assert.equal(archivalSource.body.fields.archiveReference.fund, 'Ф. 214');

      const location = await createCatalog('places', {
        name: 'Стара Загора',
        slug: 'stara-zagora',
        placeType: 'City',
        location: { latitude: 42.4258, longitude: 25.6345 },
        historicalNames: ['Берое', 'Августа Траяна'],
      }).expect(201);
      assert.deepEqual(
        (await api.get('/api/v1/catalog/places').expect(200)).body.items,
        [],
      );
      await transitionCatalog(
        'places',
        location.body.id as string,
        'Publish',
        1,
      ).expect(200);
      const locations = await api.get('/api/v1/catalog/places').expect(200);
      assert.equal(locations.body.items[0].slug, 'stara-zagora');
      await api.get('/api/v1/catalog/places/stara-zagora').expect(200);
      const catalogSitemap = await api
        .get('/api/v1/archive/sitemap.xml')
        .expect(200);
      assert(
        catalogSitemap.text.includes('/archive/places/stara-zagora</loc>'),
      );
      await createCatalog('entities', {
        name: 'Завод Берое',
        slug: 'zavod-beroe',
        entityType: 'Organisation',
        lifeSpan: { fromYear: 1958, toYear: 1999 },
      }).expect(201);
    },
  );

  void it('should delete only the signed-in profile and keep published stories, files and translations', async () => {
    const author = await createEditor();
    const translator = await createEditor();
    const reviewer = await createEditor();
    const otherSession = await login(author.email);
    const deletion = auth + '/me/account-deletion';
    const deleteWith = (token: string, password = details.password) =>
      api.post(deletion).auth(token, { type: 'bearer' }).send({ password });
    await api.post(deletion).send({ password: details.password }).expect(401);
    await deleteWith(author.token, 'incorrect-password').expect(422);
    const materials = '/api/admin/v1/materials';

    const create = (title: string) =>
      api
        .post(materials)
        .auth(author.token, { type: 'bearer' })
        .send({ type: 'Story', language: 'bg', title })
        .expect(201);
    const created = await create('Спомен от архива');
    const material = created.body as MaterialResponse;
    const draft = (await create('Лична чернова')).body as MaterialResponse;
    const origin = materials + '/' + material.id;
    const supported = await createUpload(author.token, 128, {
      rightsEvidence: 'Проверени права.',
    });
    const unused = await createUpload(author.token);
    const uploads = db.db().collection<{ _id: string }>('mediaUploads');
    await uploads.updateOne(
      { _id: supported.uploadId },
      {
        $set: {
          status: 'Completed',
          processingStatus: 'Ready',
          accessStatus: 'Active',
        },
      },
    );
    const working = await api
      .patch(origin)
      .auth(author.token, { type: 'bearer' })
      .set('If-Match', String(created.headers.etag))
      .send({
        body: 'История със запазен оригинал.',
        categoryIds: [randomUUID()],
        topicIds: [randomUUID()],
        sourceIds: [randomUUID()],
        mediaRefs: [{ mediaId: supported.uploadId, role: 'hero', order: 0 }],
        rights: {
          publicDisplayAllowed: true,
          statement: 'Разрешено показване.',
        },
      })
      .expect(200);
    const transition = (action: string, expectedVersion: number) =>
      api
        .post(origin + '/transitions')
        .auth(action === 'SubmitForReview' ? author.token : reviewer.token, {
          type: 'bearer',
        })
        .send({ action, expectedVersion })
        .expect(200);
    await transition(
      'SubmitForReview',
      (working.body as MaterialResponse).version,
    );
    await transition('StartReview', 3);
    const published = await transition('Publish', 4);
    const publicUrl = '/api/v1/materials/' + material.slug;
    const publicOriginal = await api.get(publicUrl).expect(200);
    const proposals =
      '/api/v1/author/materials/' + material.id + '/translation-proposals';
    const proposal = await api
      .post(proposals)
      .auth(translator.token, { type: 'bearer' })
      .send({
        locale: 'en',
        sourceRevisionNumber: 2,
        content: { title: 'Archive story', body: 'The published translation.' },
      })
      .expect(201);
    const item = String(proposal.headers.location);
    const submitted = await api
      .post(item + '/submissions')
      .auth(translator.token, { type: 'bearer' })
      .set('If-Match', String(proposal.headers.etag))
      .expect(200);
    const approved = await api
      .post(
        '/api/admin/v1/translation-proposals/' +
          proposal.body.id +
          '/publication',
      )
      .auth(reviewer.token, { type: 'bearer' })
      .set('If-Match', String(submitted.headers.etag))
      .send({
        expectedPublicationVersion: 0,
        reviewedOriginalRevisionNumber: 2,
      })
      .expect(200);
    const english = await api.get(publicUrl + '/translations/en').expect(200);
    await api
      .put(item)
      .auth(translator.token, { type: 'bearer' })
      .set('If-Match', String(approved.headers.etag))
      .send({
        content: {
          title: 'New private translation',
          body: 'Delete this translated draft.',
        },
      })
      .expect(200);
    await api
      .patch(origin)
      .auth(author.token, { type: 'bearer' })
      .set('If-Match', String(published.headers.etag))
      .send({ title: 'Работна редакция на оригинала' })
      .expect(200);

    await api
      .put('/api/v1/account/saved-materials/' + material.id)
      .auth(author.token, { type: 'bearer' })
      .expect(204);
    const requests = await Promise.all([
      deleteWith(author.token),
      deleteWith(otherSession.token),
    ]);
    assert(
      requests.every(({ status }) => status === 200 || status === 401),
      JSON.stringify(requests.map(({ status, body }) => ({ status, body }))),
    );
    const receipts = requests.filter(({ status }) => status === 200);
    assert(receipts.length);
    assert.equal(new Set(receipts.map(({ body }) => body.reference)).size, 1);
    assert.equal(receipts[0].body.filesPending, true);
    assert.equal(
      await db
        .db()
        .collection<{ _id: string }>('accountDeletions')
        .countDocuments({ _id: author.id }),
      1,
    );
    await api
      .get(auth + '/me')
      .auth(otherSession.token, { type: 'bearer' })
      .expect(401);
    await api
      .post(auth + '/refresh')
      .auth(otherSession.refreshToken, { type: 'bearer' })
      .expect(401);
    await api
      .get(materials + '/' + draft.id)
      .auth(reviewer.token, { type: 'bearer' })
      .expect(404);
    await api
      .get(publicUrl)
      .expect(200, { ...publicOriginal.body, authorAnonymized: true });
    staleHits = [
      { _id: material.id, _source: { revision: 2 }, sort: [1, material.id] },
    ];
    try {
      const search = await api
        .get('/api/v1/archive/search')
        .query({ q: 'Спомен' })
        .expect(200);
      assert.equal(search.body.items[0].authorAnonymized, true);
    } finally {
      staleHits = undefined;
    }
    await api.get(publicUrl + '/translations/en').expect(200, english.body);
    assert.equal(
      await db
        .db()
        .collection('savedMaterials')
        .countDocuments({ accountId: author.id }),
      0,
    );
    assert.equal(
      await uploads.countDocuments({
        _id: supported.uploadId,
        accessStatus: 'Active',
      }),
      1,
    );

    const pendingVariant = await api
      .post(proposals)
      .auth(translator.token, { type: 'bearer' })
      .send({
        locale: 'fr',
        sourceRevisionNumber: 2,
        content: {
          title: 'Récit des archives',
          body: 'Une proposition pendant la suppression.',
        },
      })
      .expect(201);
    const pendingSubmission = await api
      .post(String(pendingVariant.headers.location) + '/submissions')
      .auth(translator.token, { type: 'bearer' })
      .set('If-Match', String(pendingVariant.headers.etag))
      .expect(200);
    const decisionPath =
      '/api/admin/v1/translation-proposals/' + pendingVariant.body.id;
    const [receipt, decision] = await Promise.all([
      deleteWith(translator.token).expect(200),
      api
        .post(decisionPath + '/publication')
        .auth(reviewer.token, { type: 'bearer' })
        .set('If-Match', String(pendingSubmission.headers.etag))
        .send({
          expectedPublicationVersion: 0,
          reviewedOriginalRevisionNumber: 2,
        }),
    ]);
    assert.equal(receipt.body.filesPending, false);
    if (decision.status === 200) {
      const retained = await api
        .get(publicUrl + '/translations/fr')
        .expect(200);
      assert.equal(retained.body.content.title, 'Récit des archives');
      const comparison = await api
        .get(decisionPath + '/comparison')
        .query({ view: 'published' })
        .auth(reviewer.token, { type: 'bearer' })
        .expect(200);
      assert.equal(comparison.body.contributorName, undefined);
    } else {
      assert(
        [404, 409, 412].includes(decision.status),
        String(decision.status),
      );
      await api.get(publicUrl + '/translations/fr').expect(404);
    }
    await api.get(publicUrl + '/translations/en').expect(200, english.body);
    assert.equal(
      await db
        .db()
        .collection('translationRevisions')
        .countDocuments({ proposalId: proposal.body.id }),
      1,
    );
    const reviewedTranslation = await api
      .get(
        '/api/admin/v1/translation-proposals/' +
          proposal.body.id +
          '/comparison',
      )
      .query({ view: 'published' })
      .auth(reviewer.token, { type: 'bearer' })
      .expect(200);
    assert.equal(reviewedTranslation.body.contributorName, undefined);

    const erasures = '/internal/media/v1/erasures';
    await api
      .post(erasures + '/lease')
      .auth(reviewer.token, { type: 'bearer' })
      .expect(401);
    await uploads.updateOne(
      { _id: unused.uploadId },
      { $set: { erasureAvailableAt: new Date(0) } },
    );
    const lease = () =>
      api.post(erasures + '/lease').auth(mediaServiceToken, { type: 'bearer' });
    const first = await lease().expect(200);
    assert.equal(first.body.assetId, unused.uploadId);
    await uploads.updateOne(
      { _id: unused.uploadId },
      { $set: { erasureAvailableAt: new Date(0) } },
    );
    const second = await lease().expect(200);
    const complete = (attemptId: string) =>
      api
        .post(erasures + '/' + unused.uploadId + '/complete')
        .auth(mediaServiceToken, { type: 'bearer' })
        .send({ attemptId });
    await complete(first.body.attemptId).expect(409);
    await complete(second.body.attemptId).expect(204);
    await complete(second.body.attemptId).expect(204);
    assert.equal(await uploads.countDocuments({ _id: unused.uploadId }), 0);
    assert.equal(
      await uploads.countDocuments({
        _id: supported.uploadId,
        accessStatus: 'Active',
      }),
      1,
    );

    const administrator = await createAdministrator();
    const unverified = await login(administrator.email);
    await deleteWith(unverified.token).expect(403);
    await api
      .get(auth + '/me')
      .auth(unverified.token, { type: 'bearer' })
      .expect(200);
  });

  void it('should keep passwords, tokens and MFA values out of application logs', () => {
    for (const value of sensitiveSamples) {
      assert(!serverLog.includes(value));
    }
  });
});
