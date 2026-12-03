import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { isUUID } from 'class-validator';
import type { Connection, Model } from 'mongoose';
import databaseConfig from './database/database.config';
import { AccountDeletionModule } from './publishing/account-deletion.module';
import { AccountDeletionService } from './publishing/account-deletion.service';
import { AccountDeletion } from './publishing/persistence/account-deletion.schema';

@Module({
  imports: [
    ConfigModule.forRoot({ load: [databaseConfig] }),
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri: config.getOrThrow<string>('database.url'),
        serverSelectionTimeoutMS: 5_000,
        retryAttempts: 1,
      }),
    }),
    AccountDeletionModule,
  ],
})
class AccountDeletionJournalModule {}

type DeletionEntry = {
  accountId: string;
  reference: string;
  completedAtUtc: string;
  filesPending: boolean;
};

function invalidJournal(): never {
  throw new Error('Invalid account deletion journal.');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function date(value: unknown): Date {
  if (typeof value !== 'string') invalidJournal();
  const result = new Date(value);
  if (!Number.isFinite(result.getTime()) || result.toISOString() !== value)
    invalidJournal();
  return result;
}

function readJournal(input: string, database: string): AccountDeletion[] {
  const value: unknown = JSON.parse(input);
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    value.database !== database ||
    !Array.isArray(value.entries)
  )
    invalidJournal();
  const capturedAt = date(value.capturedAtUtc);
  const accounts = new Set<string>();
  const references = new Set<string>();
  return value.entries.map((entry: unknown) => {
    if (
      !isRecord(entry) ||
      typeof entry.accountId !== 'string' ||
      !isUUID(entry.accountId, '7') ||
      typeof entry.reference !== 'string' ||
      !isUUID(entry.reference, '7') ||
      typeof entry.filesPending !== 'boolean'
    )
      invalidJournal();
    const completedAt = date(entry.completedAtUtc);
    if (
      completedAt > capturedAt ||
      accounts.has(entry.accountId) ||
      references.has(entry.reference)
    )
      invalidJournal();
    accounts.add(entry.accountId);
    references.add(entry.reference);
    return {
      _id: entry.accountId,
      reference: entry.reference,
      completedAt,
      filesPending: entry.filesPending,
    };
  });
}

async function main(): Promise<void> {
  const [action] = process.argv.slice(2);
  if (!['export', 'replay'].includes(action) || process.argv.length !== 3) {
    throw new Error('Usage: account-deletion-journal export|replay');
  }

  const app = await NestFactory.createApplicationContext(
    AccountDeletionJournalModule,
    {
      abortOnError: false,
      logger: false,
    },
  );
  try {
    const database = app.get<Connection>(getConnectionToken()).name;
    const markers = app.get<Model<AccountDeletion>>(
      getModelToken(AccountDeletion.name),
    );
    const local = await markers
      .find()
      .select('_id reference completedAt filesPending')
      .sort({ _id: 1 })
      .lean()
      .exec();
    if (action === 'export') {
      const entries: DeletionEntry[] = local.map(
        ({ _id, reference, completedAt, filesPending }) => ({
          accountId: _id,
          reference,
          completedAtUtc: completedAt.toISOString(),
          filesPending,
        }),
      );
      process.stdout.write(
        JSON.stringify({
          version: 1,
          database,
          capturedAtUtc: new Date().toISOString(),
          entries,
        }) + '\n',
      );
      return;
    }

    process.stdin.setEncoding('utf8');
    let input = '';
    for await (const chunk of process.stdin as AsyncIterable<string>)
      input += chunk;
    const entries = readJournal(input, database);
    const incoming = new Map(entries.map((entry) => [entry._id, entry]));
    for (const marker of local) {
      const entry = incoming.get(marker._id);
      if (
        !entry ||
        entry.reference !== marker.reference ||
        entry.completedAt.getTime() !== marker.completedAt.getTime()
      ) {
        throw new Error(
          'The journal does not include every deletion in this snapshot.',
        );
      }
    }

    const deletion = app.get(AccountDeletionService);
    for (const marker of entries) await deletion.reapply(marker);
    process.stdout.write(JSON.stringify({ replayed: entries.length }) + '\n');
  } finally {
    await app.close();
  }
}

void main().catch(() => {
  // Process output must not leak account IDs, credential values or file contents.
  process.stderr.write(
    'Account deletion journal operation failed. Check the target database and journal.\n',
  );
  process.exitCode = 1;
});
