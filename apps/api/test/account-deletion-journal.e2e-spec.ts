import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { it } from 'node:test';
import { mongo } from 'mongoose';
import { uuidv7 } from 'uuidv7';

const base =
  process.env.API_TEST_DATABASE_URL ??
  'mongodb://127.0.0.1:27017/archive_test?replicaSet=rs0&directConnection=true';

async function journal(
  action: 'export' | 'replay',
  env: NodeJS.ProcessEnv,
  input = '',
) {
  const child = spawn(
    process.execPath,
    ['dist/account-deletion-journal', action],
    { env, stdio: ['pipe', 'pipe', 'pipe'], timeout: 15_000 },
  );
  child.stdin.on('error', () => {
    /* An early rejection can close stdin. */
  });
  child.stdin.end(input);
  const [[code], output, error] = await Promise.all([
    once(child, 'close') as Promise<[number | null]>,
    text(child.stdout),
    text(child.stderr),
  ]);
  return { code, output, error };
}

void it(
  'should reapply the current deletion journal to an older database and tolerate repetition',
  { timeout: 45_000 },
  async () => {
    const url = new URL(base);
    url.pathname = '/archive_replay_' + randomUUID().replaceAll('-', '');
    const env = { ...process.env, DATABASE_URL: url.toString() };
    const client = new mongo.MongoClient(url.toString());
    await client.connect();
    const database = client.db();
    const collection = (name: string) =>
      database.collection<{ _id: string } & Record<string, unknown>>(name);
    const author = uuidv7();
    const translator = uuidv7();
    const noContent = uuidv7();
    const other = uuidv7();
    const committed = new Date();
    const deletions = [author, translator, noContent].map((_id) => ({
      _id,
      reference: uuidv7(),
      completedAt: committed,
      filesPending: false,
    }));
    const story = uuidv7();
    const draft = uuidv7();
    const slot = uuidv7();
    const proposal = uuidv7();
    const approved = uuidv7();
    const pending = uuidv7();
    const linkedUpload = uuidv7();
    const unusedUpload = uuidv7();
    const originalId = uuidv7();
    const anonymous = '00000000-0000-0000-0000-000000000000';

    try {
      await collection('accountDeletions').insertMany(deletions);
      const exported = await journal('export', env);
      assert.equal(exported.code, 0, exported.error);
      assert.match(exported.output, new RegExp(deletions[0].reference));

      // Recreate the state from before the three profiles were deleted.
      await database.dropDatabase();
      await collection('users').insertMany(
        [author, translator, noContent, other].map((_id, index) => ({
          _id,
          email: `restore-fixture-${index}@example.test`,
        })),
      );
      await collection('sessions').insertMany(
        [author, translator, noContent, other].map((accountId) => ({
          _id: uuidv7(),
          accountId,
          expiresAt: new Date(Date.now() + 60_000),
        })),
      );
      await collection('materials').insertMany([
        {
          _id: story,
          authorId: author,
          slug: 'old-story',
          version: 5,
          publishedRevisionNumber: 1,
        },
        { _id: draft, authorId: author, slug: 'unpublished', version: 1 },
      ]);
      await collection('materialRevisions').insertMany([
        {
          _id: originalId,
          materialId: story,
          createdByUserId: author,
          revisionNumber: 1,
          content: {
            title: 'Възстановен архив',
            mediaRefs: [{ mediaId: linkedUpload }],
          },
        },
        {
          _id: uuidv7(),
          materialId: draft,
          createdByUserId: author,
          revisionNumber: 1,
        },
      ]);
      await collection('materialTranslations').insertOne({
        _id: slot,
        materialId: story,
        locale: 'en',
        publishedRevisionId: approved,
      });
      await collection('translationProposals').insertOne({
        _id: proposal,
        translationId: slot,
        contributorId: translator,
        latestRevisionId: pending,
        status: 'Draft',
        version: 3,
      });
      await collection('translationRevisions').insertMany([
        {
          _id: approved,
          proposalId: proposal,
          contributorId: translator,
          revisionNumber: 1,
          content: { title: 'Published' },
        },
        {
          _id: pending,
          proposalId: proposal,
          contributorId: translator,
          revisionNumber: 2,
          content: { title: 'Private edit' },
        },
      ]);
      await collection('mediaUploads').insertMany([
        {
          _id: linkedUpload,
          accountId: author,
          fileKey: randomBytes(32).toString('hex'),
          storageLocationId: 'archive',
          accessVersion: 1,
          accessStatus: 'Active',
        },
        {
          _id: unusedUpload,
          accountId: author,
          fileKey: randomBytes(32).toString('hex'),
          storageLocationId: 'archive',
          accessVersion: 1,
          accessStatus: 'Active',
        },
      ]);

      // Incomplete or foreign journals must fail before changing the snapshot.
      await collection('accountDeletions').insertOne(deletions[2]);
      for (const invalid of [
        exported.output.replace(database.databaseName, 'another_archive'),
        exported.output.replace(deletions[2].reference, uuidv7()),
      ]) {
        const result = await journal('replay', env, invalid);
        assert.equal(result.code, 1);
        assert.equal(await collection('users').countDocuments(), 4);
      }

      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await journal('replay', env, exported.output);
        assert.equal(result.code, 0, result.error);
        assert.equal(result.output.trim(), '{"replayed":3}');
        assert.equal(await collection('users').countDocuments(), 1);
        assert.equal(
          await collection('sessions').countDocuments({ accountId: other }),
          1,
        );
        assert.equal(await collection('sessions').countDocuments(), 1);
        assert.equal(
          await collection('materials').countDocuments({ _id: draft }),
          0,
        );
        assert.equal(
          await collection('materialRevisions').countDocuments({
            materialId: draft,
          }),
          0,
        );
        assert.equal(
          await collection('materials').countDocuments({
            _id: story,
            authorId: anonymous,
            slug: 'old-story',
            version: 6,
          }),
          1,
        );
        assert.equal(
          await collection('materialRevisions').countDocuments({
            _id: originalId,
            createdByUserId: anonymous,
          }),
          1,
        );
        assert.equal(
          await collection('materialTranslations').countDocuments({
            _id: slot,
            publishedRevisionId: approved,
          }),
          1,
        );
        assert.equal(
          await collection('translationRevisions').countDocuments({
            _id: approved,
            contributorId: proposal,
          }),
          1,
        );
        assert.equal(
          await collection('translationRevisions').countDocuments({
            _id: pending,
          }),
          0,
        );
        assert.equal(
          await collection('mediaUploads').countDocuments({
            _id: linkedUpload,
            accountId: anonymous,
            accessStatus: 'Active',
            accessVersion: 2,
          }),
          1,
        );
        assert.equal(
          await collection('mediaUploads').countDocuments({
            _id: unusedUpload,
            accountId: anonymous,
            accessStatus: 'Removed',
            accessVersion: 2,
            erasureAvailableAt: { $exists: true },
          }),
          1,
        );
        assert.equal(
          await collection('outboxEvents').countDocuments({
            aggregateId: story,
            eventType: 'MaterialAuthorAnonymized',
          }),
          1,
        );
        assert.equal(await collection('accountDeletions').countDocuments(), 3);
      }
    } finally {
      await database.dropDatabase();
      await client.close();
    }
  },
);
