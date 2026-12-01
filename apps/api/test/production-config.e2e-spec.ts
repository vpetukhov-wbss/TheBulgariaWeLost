import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { it } from 'node:test';

const mediaKeys = [
  'MEDIA_SERVICE_TOKEN',
  'MEDIA_UPLOAD_GRANT_SECRET',
  'MEDIA_READ_GRANT_SECRET',
] as const;

const secretKeys = [
  'AUTH_JWT_SECRET',
  'AUTH_REFRESH_SECRET',
  'AUTH_FORGOT_SECRET',
  'AUTH_CONFIRM_EMAIL_SECRET',
  'AUTH_MFA_ENCRYPTION_KEY',
  ...mediaKeys,
  'MEDIA_PROBE_TOKEN',
  'OPERATIONS_BACKUP_REPORT_TOKEN',
] as const;

const secrets = Object.fromEntries(
  secretKeys.map((key) => [key, randomBytes(32).toString('hex')]),
);
const testConfig = {
  ...secrets,
  NODE_ENV: 'production',
  AUTH_JWT_TOKEN_EXPIRES_IN: '15m',
  AUTH_REFRESH_TOKEN_EXPIRES_IN: '30d',
  AUTH_FORGOT_TOKEN_EXPIRES_IN: '30m',
  AUTH_CONFIRM_EMAIL_TOKEN_EXPIRES_IN: '1d',
  MEDIA_PROBE_ORIGIN: 'http://media:8080',
};

function loadConfig(overrides: Record<string, string> = {}) {
  const result = spawnSync(
    process.execPath,
    [
      '-e',
      `
      require('reflect-metadata');
      require('./dist/auth/config/auth.config').default();
      require('./dist/media/config/media.config').default();
      `,
    ],
    {
      env: { ...process.env, ...testConfig, ...overrides },
      encoding: 'utf8',
      timeout: 10_000,
    },
  );
  assert.ifError(result.error);
  const output = result.stdout + result.stderr;
  assert(
    Object.values(secrets).every((value) => !output.includes(value)),
    'Configuration diagnostics must omit credential values.',
  );
  return { status: result.status, output };
}

void it('should accept distinct explicit production credentials', () => {
  assert.equal(loadConfig().status, 0);
});

void it('should keep the development media fallbacks', () => {
  const result = loadConfig({
    NODE_ENV: 'development',
    MEDIA_SERVICE_TOKEN: '',
    MEDIA_UPLOAD_GRANT_SECRET: '',
    MEDIA_READ_GRANT_SECRET: '',
  });
  assert.equal(result.status, 0);
});

void it('should reject whitespace-only required production media credentials', () => {
  for (const key of mediaKeys) {
    const result = loadConfig({ [key]: '   ' });
    assert.equal(result.status, 1, key);
    assert(
      result.output.includes(
        'MEDIA_SERVICE_TOKEN, MEDIA_UPLOAD_GRANT_SECRET and MEDIA_READ_GRANT_SECRET are required.',
      ),
    );
  }
});

void it('should reject a short production auth secret padded with whitespace', () => {
  const result = loadConfig({ AUTH_JWT_SECRET: 'example'.padEnd(64) });
  assert.equal(result.status, 1);
  assert(result.output.includes('Configure five strong auth secrets'));
});

void it('should reject auth secrets reused for media grants, service calls or backup reports', () => {
  const cases = {
    MEDIA_SERVICE_TOKEN: secrets.AUTH_REFRESH_SECRET,
    MEDIA_UPLOAD_GRANT_SECRET: secrets.AUTH_CONFIRM_EMAIL_SECRET,
    MEDIA_READ_GRANT_SECRET: secrets.AUTH_JWT_SECRET,
    MEDIA_PROBE_TOKEN: secrets.AUTH_MFA_ENCRYPTION_KEY,
    OPERATIONS_BACKUP_REPORT_TOKEN: secrets.AUTH_FORGOT_SECRET,
  };
  for (const [key, value] of Object.entries(cases)) {
    const result = loadConfig({ [key]: value });
    assert.equal(result.status, 1, key);
    assert(result.output.includes('distinct from auth secrets'));
  }
});
