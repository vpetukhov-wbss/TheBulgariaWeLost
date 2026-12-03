import {
  ConflictException,
  Injectable,
  NotFoundException,
  PreconditionFailedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import {
  Connection,
  Model,
  mongo,
  type ClientSession,
  type PipelineStage,
} from 'mongoose';
import { uuidv7 } from 'uuidv7';
import { AccountWriteService } from '../auth/account-write.service';
import { Account } from '../auth/persistence/account.schema';
import type { SignedInAccount } from '../auth/strategies/jwt.strategy';
import { AuditTargetType } from '../back-office/audit-event.types';
import type { StoryLocaleCode } from '../locales/locale-registry';
import type {
  ContributorTranslationSourceDto,
  CreateTranslationProposalDto,
  ListTranslationReviewsDto,
  PublicTranslationDto,
  PublishTranslationDto,
  SaveTranslationDraftDto,
  TranslationComparisonDto,
  TranslationContentDto,
  TranslationDecisionDto,
  TranslationProposalDetailDto,
  TranslationProposalSummaryDto,
  TranslationReviewItemDto,
  TranslationReviewPageDto,
  TranslationSourceDto,
  WithdrawTranslationDto,
} from './dto/translation.dto';
import { Material, MaterialRevision } from './persistence/material.schema';
import {
  PublishingAuditEvent,
  PublishingOutboxEvent,
} from './persistence/publishing-event.schema';
import {
  MaterialTranslation,
  TranslationProposal,
  TranslationProposalStatus,
  TranslationRevision,
  type TranslationContent,
} from './persistence/translation.schema';
import { PublishingService } from './publishing.service';

type ProposalRevision = {
  proposal: TranslationProposal;
  translation: MaterialTranslation;
  revision: TranslationRevision;
};

@Injectable()
export class TranslationService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Material.name) private readonly materials: Model<Material>,
    @InjectModel(Account.name) private readonly accounts: Model<Account>,
    @InjectModel(MaterialRevision.name)
    private readonly originals: Model<MaterialRevision>,
    @InjectModel(MaterialTranslation.name)
    private readonly translations: Model<MaterialTranslation>,
    @InjectModel(TranslationProposal.name)
    private readonly proposals: Model<TranslationProposal>,
    @InjectModel(TranslationRevision.name)
    private readonly revisions: Model<TranslationRevision>,
    @InjectModel(PublishingAuditEvent.name)
    private readonly audit: Model<PublishingAuditEvent>,
    @InjectModel(PublishingOutboxEvent.name)
    private readonly outbox: Model<PublishingOutboxEvent>,
    private readonly publishing: PublishingService,
    private readonly accountWrite: AccountWriteService,
  ) {}

  async contributorSource(
    materialId: string,
    contributorId: string,
  ): Promise<ContributorTranslationSourceDto> {
    return this.connection.transaction(async (session) => {
      const material = await this.sourceMaterial(
        materialId,
        contributorId,
        session,
      );
      const owned = material.authorId === contributorId;
      const revisionNumber = owned
        ? (material.workingRevisionNumber ?? material.publishedRevisionNumber)
        : material.publishedRevisionNumber;
      if (!revisionNumber) this.notFound();
      return {
        ...(await this.originalSource(material, revisionNumber, session)),
        owned,
      };
    });
  }

  async listMine(
    materialId: string,
    contributorId: string,
  ): Promise<TranslationProposalSummaryDto[]> {
    await this.sourceMaterial(materialId, contributorId);
    const translations = await this.translations.find({ materialId }).exec();
    const locales = new Map(
      translations.map(({ _id, locale }) => [_id, locale]),
    );
    const proposals = await this.proposals
      .find({ translationId: { $in: [...locales.keys()] }, contributorId })
      .sort({ updatedAt: -1, _id: -1 })
      .exec();
    return proposals.map((proposal) => {
      const locale = locales.get(proposal.translationId);
      if (!locale) this.notFound();
      return this.summary(proposal, locale);
    });
  }

  async create(
    materialId: string,
    contributorId: string,
    dto: CreateTranslationProposalDto,
  ): Promise<TranslationProposalDetailDto> {
    const material = await this.sourceMaterial(materialId, contributorId);
    if (material.language.toLowerCase() === dto.locale.toLowerCase()) {
      throw new UnprocessableEntityException({
        code: 'translation_matches_original',
      });
    }
    await this.requireSourceRevision(
      material,
      contributorId,
      dto.sourceRevisionNumber,
    );
    const translation = await this.ensureLanguage(materialId, dto.locale);
    const identity = { translationId: translation._id, contributorId };
    try {
      return await this.connection.transaction(async (session) => {
        await this.accountWrite.requireActive(contributorId, session);
        const source = await this.sourceMaterial(
          materialId,
          contributorId,
          session,
        );
        await this.requireSourceRevision(
          source,
          contributorId,
          dto.sourceRevisionNumber,
          session,
        );
        const [proposal] = await this.proposals.create(
          [{ ...identity, latestRevisionId: uuidv7() }],
          { session },
        );
        const revision = await this.append(
          proposal,
          1,
          dto.sourceRevisionNumber,
          dto.content,
          proposal.latestRevisionId,
          session,
        );
        const currentTranslation = await this.translations
          .findById(translation._id)
          .session(session)
          .exec();
        if (!currentTranslation) this.notFound();
        return this.detail(
          { proposal, translation: currentTranslation, revision },
          source,
        );
      });
    } catch (error: unknown) {
      if (!(error instanceof mongo.MongoServerError) || error.code !== 11000)
        throw error;
      const existing = await this.proposals.findOne(identity).exec();
      if (!existing) throw error;
      throw new ConflictException({
        code: 'translation_proposal_exists',
        message: 'A proposal already exists for this contributor and language.',
      });
    }
  }

  async getMine(
    id: string,
    contributorId: string,
  ): Promise<TranslationProposalDetailDto> {
    const entry = await this.entry({ _id: id, contributorId });
    const material = await this.sourceMaterial(
      entry.translation.materialId,
      contributorId,
    );
    return this.detail(entry, material);
  }

  async save(
    id: string,
    contributorId: string,
    version: number,
    dto: SaveTranslationDraftDto,
  ): Promise<TranslationProposalDetailDto> {
    return this.connection.transaction(async (session) => {
      await this.accountWrite.requireActive(contributorId, session);
      const entry = await this.entry({ _id: id, contributorId }, session);
      const { proposal, translation, revision } = entry;
      const material = await this.sourceMaterial(
        translation.materialId,
        contributorId,
        session,
      );
      this.requireVersion(proposal.version, version);
      if (proposal.status === TranslationProposalStatus.Submitted)
        this.invalidStatus();
      const sourceRevisionNumber =
        dto.sourceRevisionNumber ?? revision.sourceRevisionNumber;
      if (sourceRevisionNumber !== revision.sourceRevisionNumber) {
        await this.requireSourceRevision(
          material,
          contributorId,
          sourceRevisionNumber,
          session,
        );
      }
      const revisionId = uuidv7();
      const updated = await this.change(
        proposal,
        {
          status: TranslationProposalStatus.Draft,
          latestRevisionId: revisionId,
        },
        session,
      );
      const saved = await this.append(
        proposal,
        revision.revisionNumber + 1,
        sourceRevisionNumber,
        dto.content,
        revisionId,
        session,
      );
      return this.detail(
        { proposal: updated, translation, revision: saved },
        material,
      );
    });
  }

  async submit(
    id: string,
    contributorId: string,
    version: number,
  ): Promise<TranslationProposalDetailDto> {
    return this.connection.transaction(async (session) => {
      await this.accountWrite.requireActive(contributorId, session);
      const entry = await this.entry({ _id: id, contributorId }, session);
      const { proposal, translation, revision } = entry;
      const material = await this.sourceMaterial(
        translation.materialId,
        contributorId,
        session,
      );
      // Replaying the same transition returns its receipt while this submission is current.
      if (
        proposal.status === TranslationProposalStatus.Submitted &&
        proposal.version === version + 1
      )
        return this.detail(entry, material);
      this.requireVersion(proposal.version, version);
      if (proposal.status !== TranslationProposalStatus.Draft)
        this.invalidStatus();
      if (
        !revision.content.body?.trim() &&
        !revision.content.blocks?.some((block) => block.text.trim())
      ) {
        throw new UnprocessableEntityException({
          code: 'translation_text_required',
        });
      }
      const updated = await this.change(
        proposal,
        { status: TranslationProposalStatus.Submitted },
        session,
        true,
      );
      return this.detail({ ...entry, proposal: updated }, material);
    });
  }

  async review(id: string): Promise<TranslationProposalDetailDto> {
    const entry = await this.entry({ _id: id, reviewed: true });
    const material = await this.materials
      .findById(entry.translation.materialId)
      .exec();
    if (!material) this.notFound();
    return this.detail(entry, material);
  }

  async reviewQueue(
    dto: ListTranslationReviewsDto,
  ): Promise<TranslationReviewPageDto> {
    const status = dto.status ?? TranslationProposalStatus.Submitted;
    const page = dto.page ?? 1;
    const pageSize = 30;
    const locale = dto.locale;
    const pagination: PipelineStage[] = [
      { $skip: (page - 1) * pageSize },
      { $limit: pageSize + 1 },
    ];
    const sort: PipelineStage = { $sort: { updatedAt: -1, _id: -1 } };
    const published = status === TranslationProposalStatus.Published;
    const selection: PipelineStage[] = published
      ? [
          {
            $match: {
              publishedRevisionId: { $exists: true },
              ...(locale ? { locale } : {}),
            },
          },
          sort,
          ...pagination,
          {
            $project: {
              translation: '$$ROOT',
              revisionId: '$publishedRevisionId',
            },
          },
        ]
      : [
          { $match: { status } },
          sort,
          {
            $lookup: {
              from: 'materialTranslations',
              localField: 'translationId',
              foreignField: '_id',
              as: 'translation',
            },
          },
          { $unwind: '$translation' },
          ...(locale ? [{ $match: { 'translation.locale': locale } }] : []),
          ...pagination,
          { $project: { translation: 1, revisionId: '$latestRevisionId' } },
        ];
    const pipeline: PipelineStage[] = [
      ...selection,
      {
        $lookup: {
          from: 'translationRevisions',
          localField: 'revisionId',
          foreignField: '_id',
          as: 'revision',
        },
      },
      { $unwind: '$revision' },
      {
        $lookup: {
          from: 'materialRevisions',
          let: {
            materialId: '$translation.materialId',
            number: '$revision.sourceRevisionNumber',
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$materialId', '$$materialId'] },
                    { $eq: ['$revisionNumber', '$$number'] },
                  ],
                },
              },
            },
            { $project: { _id: 0, title: '$content.title' } },
          ],
          as: 'source',
        },
      },
      {
        $project: {
          _id: 0,
          id: '$revision.proposalId',
          locale: '$translation.locale',
          status: { $literal: status },
          title: {
            $ifNull: [
              { $arrayElemAt: ['$source.title', 0] },
              '$revision.content.title',
            ],
          },
        },
      },
    ];
    const rows = published
      ? await this.translations
          .aggregate<TranslationReviewItemDto>(pipeline)
          .exec()
      : await this.proposals
          .aggregate<TranslationReviewItemDto>(pipeline)
          .exec();
    return {
      items: rows.slice(0, pageSize),
      ...(rows.length > pageSize ? { nextPage: page + 1 } : {}),
    };
  }

  async comparison(
    id: string,
    published: boolean,
  ): Promise<TranslationComparisonDto> {
    const entry = await this.entry({ _id: id, reviewed: true, published });
    const material = await this.materials
      .findById(entry.translation.materialId)
      .exec();
    if (!material) this.notFound();
    const [source, account, original] = await Promise.all([
      this.originalSource(material, entry.revision.sourceRevisionNumber),
      this.accounts
        .findById(entry.revision.contributorId)
        .select('displayName firstName lastName')
        .lean()
        .exec(),
      this.publishing.publicById(material._id).catch((error: unknown) => {
        if (!(error instanceof NotFoundException)) throw error;
        return null;
      }),
    ]);
    const proposal = this.detail(entry, {
      publicVisibility: original !== null,
      publishedRevisionNumber: original?.revisionNumber,
    });
    if (published) {
      proposal.status = TranslationProposalStatus.Published;
      delete proposal.correctionNote;
    }
    return {
      proposal,
      source,
      ...(original && source.revisionNumber !== original.revisionNumber
        ? {
            currentSource: this.sourceDto(
              material,
              original.revisionNumber,
              original.content,
            ),
          }
        : {}),
      ...(account
        ? {
            contributorName:
              account.displayName || `${account.firstName} ${account.lastName}`,
          }
        : {}),
    };
  }

  async requestChanges(
    id: string,
    principal: SignedInAccount,
    version: number,
    dto: TranslationDecisionDto,
    correlationId: string,
  ): Promise<TranslationProposalDetailDto> {
    return this.connection.transaction(async (session) => {
      const entry = await this.entry({ _id: id, reviewed: true }, session);
      this.requireVersion(entry.proposal.version, version);
      if (entry.proposal.status !== TranslationProposalStatus.Submitted)
        this.invalidStatus();
      const updated = await this.change(
        entry.proposal,
        {
          status: TranslationProposalStatus.ChangesRequested,
          correctionNote: dto.reason,
        },
        session,
      );
      const original = await this.materials
        .findById(entry.translation.materialId)
        .session(session)
        .exec();
      if (!original) this.notFound();
      await this.recordDecision(entry, principal, correlationId, session, {
        action: 'TranslationChangesRequested',
        reason: dto.reason,
      });
      return this.detail({ ...entry, proposal: updated }, original);
    });
  }

  async withdraw(
    id: string,
    principal: SignedInAccount,
    dto: WithdrawTranslationDto,
    correlationId: string,
  ): Promise<void> {
    await this.connection.transaction(async (session) => {
      const entry = await this.entry({ _id: id, published: true }, session);
      const { proposal, translation, revision } = entry;
      const withdrawn = await this.translations
        .findOneAndUpdate(
          {
            _id: translation._id,
            publicationVersion: dto.expectedPublicationVersion,
          },
          {
            $unset: { publishedRevisionId: 1 },
            $inc: { publicationVersion: 1 },
          },
          { new: true, session },
        )
        .exec();
      if (!withdrawn) this.versionConflict();
      if (
        proposal.status === TranslationProposalStatus.Published &&
        proposal.latestRevisionId === revision._id
      ) {
        await this.change(
          proposal,
          { status: TranslationProposalStatus.Withdrawn },
          session,
        );
      }
      await this.recordDecision(
        { ...entry, translation: withdrawn },
        principal,
        correlationId,
        session,
        {
          action: 'TranslationWithdrawn',
          reason: dto.reason,
        },
      );
    });
  }

  async publish(
    id: string,
    principal: SignedInAccount,
    version: number,
    dto: PublishTranslationDto,
    correlationId: string,
  ): Promise<TranslationProposalDetailDto> {
    return this.connection.transaction(async (session) => {
      const entry = await this.entry({ _id: id, reviewed: true }, session);
      const { proposal, translation, revision } = entry;
      this.requireVersion(proposal.version, version);
      if (proposal.status !== TranslationProposalStatus.Submitted)
        this.invalidStatus();
      const original = await this.publishing.publicById(
        translation.materialId,
        session,
      );
      if (
        original.revisionNumber !== dto.reviewedOriginalRevisionNumber ||
        revision.sourceRevisionNumber > original.revisionNumber
      ) {
        throw new PreconditionFailedException({
          code: 'translation_source_changed',
        });
      }
      const published = await this.translations
        .findOneAndUpdate(
          {
            _id: translation._id,
            publicationVersion: dto.expectedPublicationVersion,
          },
          {
            $set: { publishedRevisionId: revision._id },
            $inc: { publicationVersion: 1 },
          },
          { new: true, session },
        )
        .exec();
      if (!published) this.versionConflict();
      const updated = await this.change(
        proposal,
        { status: TranslationProposalStatus.Published },
        session,
      );
      await this.recordDecision(
        { ...entry, translation: published },
        principal,
        correlationId,
        session,
        {
          action: 'TranslationPublished',
          reviewedOriginalRevisionNumber: original.revisionNumber,
        },
      );
      return this.detail(
        { proposal: updated, translation: published, revision },
        {
          publicVisibility: true,
          publishedRevisionNumber: original.revisionNumber,
        },
      );
    });
  }

  async publicLanguages(slug: string): Promise<StoryLocaleCode[]> {
    const original = await this.publishing.publicBySlug(slug);
    if (!original.content.rights.publicDisplayAllowed) return [];
    return (await this.archiveEditions(original.id)).flatMap(
      ({ slot, revision }) => (revision ? [slot.locale] : []),
    );
  }

  async publicTranslation(
    slug: string,
    locale: StoryLocaleCode,
  ): Promise<PublicTranslationDto> {
    const original = await this.publishing.publicBySlug(slug);
    if (!original.content.rights.publicDisplayAllowed) this.notFound();
    const edition = await this.publishedEdition(original.id, { locale });
    if (!edition) this.notFound();
    const { revision } = edition;
    return {
      materialId: original.id,
      slug: original.slug,
      locale,
      revisionNumber: revision.revisionNumber,
      sourceRevisionNumber: revision.sourceRevisionNumber,
      content: this.content(revision.content),
    };
  }

  async publishedEdition(
    materialId: string,
    identity: { locale: StoryLocaleCode } | { _id: string },
    session?: ClientSession,
  ) {
    const slot = await this.translations
      .findOne({ materialId, ...identity })
      .session(session ?? null)
      .lean()
      .exec();
    if (!slot?.publishedRevisionId) return undefined;
    const revision = await this.revisions
      .findOne({ _id: slot.publishedRevisionId, translationId: slot._id })
      .session(session ?? null)
      .lean()
      .exec();
    return revision ? { slot, revision } : undefined;
  }

  async archiveEditions(materialId: string, session?: ClientSession) {
    const slots = await this.translations
      .find({ materialId, publicationVersion: { $gt: 0 } })
      .session(session ?? null)
      .sort({ locale: 1 })
      .lean()
      .exec();
    const publishedIds = slots.flatMap(({ publishedRevisionId }) =>
      publishedRevisionId ? [publishedRevisionId] : [],
    );
    const revisions = publishedIds.length
      ? await this.revisions
          .find({ _id: { $in: publishedIds } })
          .session(session ?? null)
          .lean()
          .exec()
      : [];
    const byId = new Map(revisions.map((revision) => [revision._id, revision]));
    return slots.map((slot) => {
      const revision = slot.publishedRevisionId
        ? byId.get(slot.publishedRevisionId)
        : undefined;
      return {
        slot,
        revision: revision?.translationId === slot._id ? revision : undefined,
      };
    });
  }

  private async ensureLanguage(
    materialId: string,
    locale: StoryLocaleCode,
  ): Promise<MaterialTranslation> {
    const identity = { materialId, locale };
    try {
      return await this.translations
        .findOneAndUpdate(
          identity,
          { $setOnInsert: identity },
          { new: true, upsert: true },
        )
        .exec();
    } catch (error: unknown) {
      if (!(error instanceof mongo.MongoServerError) || error.code !== 11000)
        throw error;
      const existing = await this.translations.findOne(identity).exec();
      if (!existing) throw error;
      return existing;
    }
  }

  private async sourceMaterial(
    materialId: string,
    contributorId: string,
    session?: ClientSession,
  ): Promise<Material> {
    const material = await this.materials
      .findById(materialId)
      .session(session ?? null)
      .exec();
    if (!material) this.notFound();
    if (material.authorId !== contributorId)
      await this.publishing.publicById(materialId, session);
    return material;
  }

  private async requireSourceRevision(
    material: Material,
    contributorId: string,
    revisionNumber: number,
    session?: ClientSession,
  ): Promise<void> {
    const matchesPublished =
      material.publishedRevisionNumber === revisionNumber;
    const matchesOwnedDraft =
      material.authorId === contributorId &&
      material.workingRevisionNumber === revisionNumber;
    if (
      (!matchesPublished && !matchesOwnedDraft) ||
      !(await this.originals
        .exists({ materialId: material._id, revisionNumber })
        .session(session ?? null))
    ) {
      throw new PreconditionFailedException({
        code: 'translation_source_changed',
      });
    }
  }

  private async entry(
    {
      _id,
      contributorId,
      reviewed,
      published,
    }: {
      _id: string;
      contributorId?: string;
      reviewed?: boolean;
      published?: boolean;
    },
    session?: ClientSession,
  ): Promise<ProposalRevision> {
    const proposal = await this.proposals
      .findOne({
        _id,
        ...(contributorId !== undefined ? { contributorId } : {}),
        ...(reviewed && !published
          ? {
              status: {
                $in: [
                  TranslationProposalStatus.Submitted,
                  TranslationProposalStatus.Published,
                  TranslationProposalStatus.ChangesRequested,
                ],
              },
            }
          : {}),
      })
      .session(session ?? null)
      .exec();
    if (!proposal) this.notFound();
    const translation = await this.translations
      .findById(proposal.translationId)
      .session(session ?? null)
      .exec();
    const revisionId = published
      ? translation?.publishedRevisionId
      : proposal.latestRevisionId;
    if (!translation || !revisionId) this.notFound();
    const revision = await this.revisions
      .findOne({
        _id: revisionId,
        proposalId: proposal._id,
        translationId: proposal.translationId,
      })
      .session(session ?? null)
      .exec();
    if (!revision) this.notFound();
    return { proposal, translation, revision };
  }

  private async change(
    proposal: TranslationProposal,
    fields: Partial<
      Pick<
        TranslationProposal,
        'status' | 'latestRevisionId' | 'correctionNote'
      >
    >,
    session: ClientSession,
    clearCorrection = false,
  ): Promise<TranslationProposal> {
    const updated = await this.proposals
      .findOneAndUpdate(
        { _id: proposal._id, version: proposal.version },
        {
          $set: fields,
          $inc: { version: 1 },
          ...(clearCorrection ? { $unset: { correctionNote: 1 } } : {}),
        },
        { new: true, session },
      )
      .exec();
    if (!updated) this.versionConflict();
    return updated;
  }

  private async append(
    proposal: TranslationProposal,
    revisionNumber: number,
    sourceRevisionNumber: number,
    content: TranslationContentDto,
    revisionId: string,
    session: ClientSession,
  ): Promise<TranslationRevision> {
    const [revision] = await this.revisions.create(
      [
        {
          _id: revisionId,
          proposalId: proposal._id,
          translationId: proposal.translationId,
          contributorId: proposal.contributorId,
          revisionNumber,
          sourceRevisionNumber,
          content: this.content(content),
        },
      ],
      { session },
    );
    return revision;
  }

  private content({
    title,
    summary,
    body,
    blocks,
  }: TranslationContent): TranslationContent {
    return {
      title,
      ...(summary != null ? { summary } : {}),
      ...(body != null ? { body } : {}),
      ...(blocks != null
        ? { blocks: blocks.map(({ id, type, text }) => ({ id, type, text })) }
        : {}),
    };
  }

  private async originalSource(
    material: Material,
    revisionNumber: number,
    session?: ClientSession,
  ): Promise<TranslationSourceDto> {
    const revision = await this.originals
      .findOne({ materialId: material._id, revisionNumber })
      .session(session ?? null)
      .exec();
    if (!revision) this.notFound();
    return this.sourceDto(material, revisionNumber, revision.content);
  }

  private sourceDto(
    material: Material,
    revisionNumber: number,
    content: TranslationContent,
  ): TranslationSourceDto {
    return {
      materialId: material._id,
      slug: material.slug,
      locale: material.language,
      revisionNumber,
      content: this.content(content),
    };
  }

  private async recordDecision(
    { proposal, translation, revision }: ProposalRevision,
    principal: SignedInAccount,
    correlationId: string,
    session: ClientSession,
    decision: {
      action:
        | 'TranslationPublished'
        | 'TranslationChangesRequested'
        | 'TranslationWithdrawn';
      reason?: string;
      reviewedOriginalRevisionNumber?: number;
    },
  ): Promise<void> {
    await this.audit.create(
      [
        {
          actorId: principal.profile.id,
          actorRole: principal.profile.role,
          targetType: AuditTargetType.Material,
          action: decision.action,
          targetId: translation.materialId,
          targetVersion:
            decision.reviewedOriginalRevisionNumber ??
            revision.sourceRevisionNumber,
          reason: decision.reason,
          metadata: {
            proposalId: proposal._id,
            locale: translation.locale,
            publicationVersion: translation.publicationVersion,
            translationRevisionNumber: revision.revisionNumber,
            sourceRevisionNumber: revision.sourceRevisionNumber,
            ...(decision.reviewedOriginalRevisionNumber
              ? {
                  reviewedOriginalRevisionNumber:
                    decision.reviewedOriginalRevisionNumber,
                }
              : {}),
          },
          correlationId,
          occurredAt: new Date(),
        },
      ],
      { session },
    );
    if (decision.action !== 'TranslationChangesRequested') {
      await this.outbox.create(
        [
          {
            eventType: decision.action,
            aggregateId: translation._id,
            aggregateVersion: translation.publicationVersion,
            payload: {
              materialId: translation.materialId,
              locale: translation.locale,
            },
            occurredAt: new Date(),
          },
        ],
        { session },
      );
    }
  }

  private summary(
    proposal: TranslationProposal,
    locale: StoryLocaleCode,
  ): TranslationProposalSummaryDto {
    return {
      id: proposal._id,
      locale,
      status: proposal.status,
      version: proposal.version,
      updatedAtUtc: proposal.updatedAt.toISOString(),
    };
  }

  private detail(
    { proposal, translation, revision }: ProposalRevision,
    original: Pick<Material, 'publicVisibility' | 'publishedRevisionNumber'>,
  ): TranslationProposalDetailDto {
    return {
      ...this.summary(proposal, translation.locale),
      materialId: translation.materialId,
      contributorId: proposal.contributorId,
      revisionNumber: revision.revisionNumber,
      sourceRevisionNumber: revision.sourceRevisionNumber,
      publicationVersion: translation.publicationVersion,
      ...(proposal.correctionNote
        ? { correctionNote: proposal.correctionNote }
        : {}),
      ...(original.publicVisibility && original.publishedRevisionNumber
        ? { currentOriginalRevisionNumber: original.publishedRevisionNumber }
        : {}),
      content: this.content(revision.content),
    };
  }

  private requireVersion(current: number, expected: number): void {
    if (current !== expected) this.versionConflict();
  }

  private versionConflict(): never {
    throw new PreconditionFailedException({ code: 'version_conflict' });
  }

  private invalidStatus(): never {
    throw new ConflictException({ code: 'translation_proposal_status' });
  }

  private notFound(): never {
    throw new NotFoundException({ code: 'translation_not_found' });
  }
}
