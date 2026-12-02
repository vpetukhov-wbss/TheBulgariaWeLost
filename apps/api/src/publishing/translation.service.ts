import {
  ConflictException,
  Injectable,
  NotFoundException,
  PreconditionFailedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, mongo, type ClientSession } from 'mongoose';
import { uuidv7 } from 'uuidv7';
import type { SignedInAccount } from '../auth/strategies/jwt.strategy';
import { AuditTargetType } from '../back-office/audit-event.types';
import type { StoryLocaleCode } from '../locales/locale-registry';
import type {
  CreateTranslationProposalDto,
  PublicTranslationDto,
  PublishTranslationDto,
  SaveTranslationDraftDto,
  TranslationContentDto,
  TranslationProposalDetailDto,
  TranslationProposalSummaryDto,
} from './dto/translation.dto';
import { Material, MaterialRevision } from './persistence/material.schema';
import { PublishingAuditEvent } from './persistence/publishing-event.schema';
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
    private readonly publishing: PublishingService,
  ) {}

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
      await this.audit.create(
        [
          {
            actorId: principal.profile.id,
            actorRole: principal.profile.role,
            targetType: AuditTargetType.Material,
            action: 'TranslationPublished',
            targetId: translation.materialId,
            targetVersion: original.revisionNumber,
            metadata: {
              proposalId: id,
              locale: translation.locale,
              publicationVersion: published.publicationVersion,
              translationRevisionNumber: revision.revisionNumber,
              sourceRevisionNumber: revision.sourceRevisionNumber,
              reviewedOriginalRevisionNumber: original.revisionNumber,
            },
            correlationId,
            occurredAt: new Date(),
          },
        ],
        { session },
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
    const languages = await this.translations
      .find({ materialId: original.id, publishedRevisionId: { $exists: true } })
      .select('locale')
      .sort({ locale: 1 })
      .exec();
    return languages.map(({ locale }) => locale);
  }

  async publicTranslation(
    slug: string,
    locale: StoryLocaleCode,
  ): Promise<PublicTranslationDto> {
    const original = await this.publishing.publicBySlug(slug);
    const translation = await this.translations
      .findOne({ materialId: original.id, locale })
      .exec();
    if (!translation?.publishedRevisionId) this.notFound();
    const revision = await this.revisions
      .findOne({
        _id: translation.publishedRevisionId,
        translationId: translation._id,
      })
      .exec();
    if (!revision) this.notFound();
    return {
      materialId: original.id,
      slug: original.slug,
      locale,
      revisionNumber: revision.revisionNumber,
      sourceRevisionNumber: revision.sourceRevisionNumber,
      content: this.content(revision.content),
    };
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
    }: { _id: string; contributorId?: string; reviewed?: boolean },
    session?: ClientSession,
  ): Promise<ProposalRevision> {
    const proposal = await this.proposals
      .findOne({
        _id,
        ...(contributorId !== undefined ? { contributorId } : {}),
        ...(reviewed
          ? {
              status: {
                $in: [
                  TranslationProposalStatus.Submitted,
                  TranslationProposalStatus.Published,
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
    const revision = await this.revisions
      .findOne({
        _id: proposal.latestRevisionId,
        proposalId: proposal._id,
        translationId: proposal.translationId,
      })
      .session(session ?? null)
      .exec();
    if (!translation || !revision) this.notFound();
    return { proposal, translation, revision };
  }

  private async change(
    proposal: TranslationProposal,
    fields: Partial<Pick<TranslationProposal, 'status' | 'latestRevisionId'>>,
    session: ClientSession,
  ): Promise<TranslationProposal> {
    const updated = await this.proposals
      .findOneAndUpdate(
        { _id: proposal._id, version: proposal.version },
        { $set: fields, $inc: { version: 1 } },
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
