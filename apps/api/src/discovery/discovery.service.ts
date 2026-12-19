import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { isUUID } from 'class-validator';
import { Connection, Model } from 'mongoose';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import type { AllConfigType } from '../config/config.type';
import {
  Material,
  MaterialRevision,
  type MaterialDraft,
  MaterialStatus,
} from '../publishing/persistence/material.schema';
import { PublishingOutboxEvent } from '../publishing/persistence/publishing-event.schema';
import { CatalogService } from '../catalog/catalog.service';
import { CatalogKind } from '../catalog/persistence/catalog.schema';
import { PublishingService } from '../publishing/publishing.service';
import type {
  ArchiveSearchItem,
  ArchiveSearchPage,
  ArchiveSearchQuery,
  RebuildSearchResult,
  SearchMetrics,
} from './discovery.dto';
import { TranslationService } from '../publishing/translation.service';
import { materialPath } from '../publishing/material-share';
import type { TranslationContent } from '../publishing/persistence/translation.schema';
import {
  languageGroup,
  SearchIndex,
  type SearchHit,
  type SearchPosition,
} from './search-index';

const materialEvents = { 'payload.materialId': { $exists: true } };
const pending = { ...materialEvents, searchProjectedAt: { $exists: false } };
const batchSize = 20;

@Injectable()
export class DiscoveryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DiscoveryService.name);
  private timer?: NodeJS.Timeout;
  private work?: Promise<void>;
  private readonly cursorKey: Buffer;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Material.name) private readonly materials: Model<Material>,
    @InjectModel(MaterialRevision.name)
    private readonly revisions: Model<MaterialRevision>,
    @InjectModel(PublishingOutboxEvent.name)
    private readonly events: Model<PublishingOutboxEvent>,
    private readonly publishing: PublishingService,
    private readonly translations: TranslationService,
    private readonly index: SearchIndex,
    private readonly config: ConfigService<AllConfigType>,
    private readonly catalog: CatalogService,
  ) {
    this.cursorKey = createHash('sha256')
      .update('archive-search-cursor-v1\0')
      .update(config.getOrThrow('auth.secret', { infer: true }))
      .digest();
  }

  onModuleInit(): void {
    if (!this.index.enabled) return;
    this.timer = setInterval(() => {
      if (this.work) return;
      this.work = this.consume()
        .catch(() => {
          this.logger.warn('Archive search outbox is temporarily unavailable.');
        })
        .finally(() => {
          this.work = undefined;
        });
    }, 2_000);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await this.work;
  }

  async search(query: ArchiveSearchQuery): Promise<ArchiveSearchPage> {
    if (query.fromYear && query.toYear && query.fromYear > query.toYear) {
      throw new BadRequestException({ code: 'invalid_year_range' });
    }
    const limit = query.limit ?? 20;
    const language = query.language?.toLowerCase();
    const languageField = language?.includes('-')
      ? 'language'
      : 'languageGroup';
    const terms = {
      type: query.type,
      [languageField]: language,
      topicIds: query.topicId,
      categoryIds: query.categoryId,
      placeIds: query.placeId,
    };
    const scope = createHash('sha256')
      .update(
        JSON.stringify([query.q ?? '', terms, query.fromYear, query.toYear]),
      )
      .digest('base64url');
    let after = this.position(query.cursor, scope);
    const items: ArchiveSearchItem[] = [];
    const filters: object[] = Object.entries(terms)
      .filter(([, value]) => Boolean(value))
      .map(([field, value]) => ({ term: { [field]: value } }));
    if (query.fromYear || query.toYear)
      filters.push({
        range: {
          historicalYear: {
            ...(query.fromYear ? { gte: query.fromYear } : {}),
            ...(query.toYear ? { lte: query.toYear } : {}),
          },
        },
      });
    // Cap hydration work on pages containing many obsolete index documents.
    const size = Math.max(20, limit);
    for (let batch = 0; batch < 4; batch++) {
      const hits = await this.index.search(
        filters,
        query.q,
        size,
        after,
        language,
      );
      for (const hit of hits) {
        after = hit.sort;
        const item = await this.hydrate(hit, query);
        if (item) items.push(item);
        if (items.length === limit) {
          const hasMore = hit !== hits[hits.length - 1] || hits.length === size;
          return {
            items,
            ...(hasMore ? { nextCursor: this.cursor(scope, after) } : {}),
          };
        }
      }
      if (hits.length < size) return { items };
    }
    return {
      items,
      ...(after ? { nextCursor: this.cursor(scope, after) } : {}),
    };
  }

  async rebuild(after?: string): Promise<RebuildSearchResult> {
    await this.index.prepare();
    const rows = await this.materials
      .find(after ? { _id: { $gt: after } } : {})
      .sort({ _id: 1 })
      .limit(batchSize + 1)
      .select('_id')
      .lean()
      .exec();
    const slice = rows.slice(0, batchSize);
    for (let start = 0; start < slice.length; start += 5) {
      await Promise.all(
        slice.slice(start, start + 5).map(({ _id }) => this.project(_id)),
      );
    }
    return {
      processed: slice.length,
      ...(rows.length > batchSize
        ? { nextAfter: slice[slice.length - 1]._id }
        : {}),
    };
  }

  async sitemap(): Promise<string> {
    const origin = new URL(
      this.config.getOrThrow('app.frontendDomain', { infer: true }),
    ).origin;
    const paths = [
      '/',
      '/bulgaria',
      '/archive',
      '/archive/periods',
      '/archive/topics',
      '/archive/categories',
      '/archive/places',
    ];
    for (const kind of [
      CatalogKind.Topics,
      CatalogKind.Categories,
      CatalogKind.Places,
    ]) {
      let after: string | undefined;
      do {
        const page = await this.catalog.publicList(kind, after);
        for (const item of page.items)
          paths.push('/archive/' + kind + '/' + encodeURIComponent(item.slug));
        after = page.nextAfter;
      } while (after && paths.length < 50_000);
    }

    const rows = this.materials
      .find({
        status: MaterialStatus.Published,
        publicVisibility: true,
      })
      .sort({ _id: 1 })
      .select('_id')
      .lean()
      .cursor();
    for await (const row of rows) {
      if (paths.length >= 50_000) break;
      try {
        const material = await this.publishing.publicById(row._id);
        if (!material.content.rights.publicDisplayAllowed) continue;
        paths.push(materialPath(material.slug));
        for (const {
          slot,
          revision,
        } of await this.translations.archiveEditions(material.id)) {
          if (revision) paths.push(materialPath(material.slug, slot.locale));
        }
      } catch (error: unknown) {
        if (!(error instanceof NotFoundException)) throw error;
      }
    }

    return (
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      paths
        .slice(0, 50_000)
        .map((path) => '<url><loc>' + origin + path + '</loc></url>')
        .join('') +
      '</urlset>'
    );
  }

  async metrics(): Promise<SearchMetrics> {
    const [total, retrying, oldest, latest] = await Promise.all([
      this.events.countDocuments(pending).exec(),
      this.events
        .countDocuments({ ...pending, searchFailures: { $gt: 0 } })
        .exec(),
      this.events
        .findOne(pending)
        .sort({ occurredAt: 1, _id: 1 })
        .lean()
        .exec(),
      this.events
        .findOne({ searchProjectedAt: { $exists: true } })
        .sort({ searchProjectedAt: -1 })
        .lean()
        .exec(),
    ]);
    return {
      enabled: this.index.enabled,
      pending: total,
      retrying,
      ...(oldest
        ? { oldestPendingAtUtc: oldest.occurredAt.toISOString() }
        : {}),
      ...(latest?.searchProjectedAt
        ? { lastProjectedAtUtc: latest.searchProjectedAt.toISOString() }
        : {}),
    };
  }

  private async consume(): Promise<void> {
    for (let count = 0; count < batchSize; count++) {
      const now = new Date();
      const token = randomUUID();
      const event = await this.events
        .findOneAndUpdate(
          {
            ...pending,
            $or: [
              { searchAvailableAt: { $exists: false } },
              { searchAvailableAt: { $lte: now } },
            ],
          },
          {
            $set: {
              searchLease: token,
              searchAvailableAt: new Date(now.getTime() + 30_000),
            },
          },
          { new: true, sort: { occurredAt: 1, _id: 1 } },
        )
        .lean()
        .exec();
      if (!event) return;
      const claim = { _id: event._id, searchLease: token };
      try {
        const materialId = event.payload.materialId;
        if (typeof materialId === 'string') await this.project(materialId);
        await this.events
          .updateOne(claim, {
            $set: { searchProjectedAt: new Date() },
            $unset: { searchLease: 1, searchAvailableAt: 1 },
          })
          .exec();
      } catch {
        const delay = Math.min(
          300_000,
          5_000 * 2 ** Math.min(event.searchFailures ?? 0, 6),
        );
        await this.events
          .updateOne(claim, {
            $inc: { searchFailures: 1 },
            $set: { searchAvailableAt: new Date(Date.now() + delay) },
            $unset: { searchLease: 1 },
          })
          .exec();
      }
    }
  }

  private async project(materialId: string): Promise<void> {
    // Material and edition counters must come from the same snapshot. Their
    // sum is monotonic for a slot, including withdrawal and republication.
    const snapshot = await this.connection.transaction(
      async (session) => {
        const material = await this.materials
          .findById(materialId)
          .session(session)
          .lean()
          .exec();
        if (!material) return undefined;
        const revision =
          material.status === MaterialStatus.Published &&
          material.publicVisibility &&
          material.publishedRevisionNumber
            ? await this.revisions
                .findOne({
                  materialId,
                  revisionNumber: material.publishedRevisionNumber,
                })
                .session(session)
                .lean()
                .exec()
            : null;
        const editions = await this.translations.archiveEditions(
          materialId,
          session,
        );
        return { material, revision, editions };
      },
      { readConcern: { level: 'snapshot' } },
    );
    if (!snapshot) return;

    const { material, revision, editions } = snapshot;
    if (!revision?.content.rights.publicDisplayAllowed) {
      await this.index.project(materialId, material.version, {
        visible: false,
      });
      for (const { slot } of editions) {
        await this.index.project(
          slot._id,
          material.version + slot.publicationVersion,
          { visible: false },
        );
      }
      return;
    }

    const { content } = revision;
    const original = {
      visible: true,
      revision: revision.revisionNumber,
      type: material.type,
      language: material.language,
      categoryIds: content.categoryIds,
      topicIds: content.topicIds,
      placeIds: content.placeIds ?? [],
      historicalYear: content.historicalYear ?? null,
    };
    await this.index.project(
      materialId,
      material.version,
      original,
      this.searchText(content),
    );
    for (const { slot, revision: translated } of editions) {
      const version = material.version + slot.publicationVersion;
      if (!translated) {
        await this.index.project(slot._id, version, { visible: false });
        continue;
      }
      const edition = {
        ...original,
        materialId,
        language: slot.locale,
        translationRevisionId: translated._id,
        publicationVersion: slot.publicationVersion,
      };
      await this.index.project(
        slot._id,
        version,
        edition,
        this.searchText(translated.content),
      );
    }
  }

  private searchText(
    content: TranslationContent & Pick<MaterialDraft, 'subtitle' | 'episode'>,
  ) {
    return {
      title: content.title,
      summary: content.summary ?? '',
      body: [
        content.subtitle,
        content.body,
        ...(content.blocks ?? []).map(({ text }) => text),
        content.episode?.transcript,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }

  private async hydrate(
    { _id, _source }: SearchHit,
    query: ArchiveSearchQuery,
  ): Promise<ArchiveSearchItem | undefined> {
    if (_source.materialId && !query.q && !query.language) return undefined;
    const id = _source.materialId ?? _id;
    if (!isUUID(id, '7') || !isUUID(_id, '7')) return undefined;
    try {
      const material = await this.publishing.publicById(id);
      const { content } = material;
      if (
        material.revisionNumber !== _source.revision ||
        !content.rights.publicDisplayAllowed ||
        (query.type && material.type !== query.type) ||
        (query.topicId && !content.topicIds.includes(query.topicId)) ||
        (query.categoryId && !content.categoryIds.includes(query.categoryId)) ||
        (query.placeId && !content.placeIds?.includes(query.placeId)) ||
        (query.fromYear &&
          (!content.historicalYear ||
            content.historicalYear < query.fromYear)) ||
        (query.toYear &&
          (!content.historicalYear || content.historicalYear > query.toYear))
      )
        return undefined;

      const edition = _source.materialId
        ? await this.translations.publishedEdition(id, { _id })
        : undefined;
      if (
        _source.materialId &&
        (!edition ||
          edition.slot.publicationVersion !== _source.publicationVersion ||
          edition.revision._id !== _source.translationRevisionId)
      )
        return undefined;

      const language = edition?.slot.locale ?? material.language;
      const requested = query.language?.toLowerCase();
      if (
        requested &&
        requested !==
          (requested.includes('-')
            ? language.toLowerCase()
            : languageGroup(language))
      ) {
        return undefined;
      }
      const { title, summary } = edition?.revision.content ?? content;
      return {
        id,
        slug: material.slug,
        canonicalPath: materialPath(material.slug, edition?.slot.locale),
        type: material.type,
        language,
        ...(material.authorAnonymized ? { authorAnonymized: true } : {}),
        title,
        ...(summary ? { summary } : {}),
        ...(material.images?.[0] ? { coverImage: material.images[0] } : {}),
        ...(content.historicalYear
          ? { historicalYear: content.historicalYear }
          : {}),
      };
    } catch (error: unknown) {
      if (error instanceof NotFoundException) return undefined;
      throw error;
    }
  }

  private position(
    value: string | undefined,
    scope: string,
  ): SearchPosition | undefined {
    if (value === undefined) return undefined;
    try {
      const encoded = Buffer.from(value, 'base64url');
      if (encoded.length < 29 || encoded.toString('base64url') !== value)
        throw new Error('Invalid cursor');
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.cursorKey,
        encoded.subarray(0, 12),
      );
      decipher.setAAD(Buffer.from(scope));
      decipher.setAuthTag(encoded.subarray(12, 28));
      const [score, id] = JSON.parse(
        Buffer.concat([
          decipher.update(encoded.subarray(28)),
          decipher.final(),
        ]).toString(),
      ) as unknown[];
      if (
        typeof score === 'number' &&
        Number.isFinite(score) &&
        typeof id === 'string' &&
        isUUID(id, '7')
      ) {
        return [score, id];
      }
    } catch {
      // Malformed cursors use the same response as cursors from a different query.
    }
    throw new BadRequestException({ code: 'invalid_cursor' });
  }

  private cursor(scope: string, [score, id]: SearchPosition): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.cursorKey, iv);
    cipher.setAAD(Buffer.from(scope));
    const data = Buffer.concat([
      cipher.update(JSON.stringify([score, id])),
      cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
  }
}
