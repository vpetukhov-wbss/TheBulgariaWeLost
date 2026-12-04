import {
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import bcrypt from 'bcryptjs';
import { Connection, Model, type ClientSession } from 'mongoose';
import { uuidv7 } from 'uuidv7';
import { availableAccount } from '../auth/account-access';
import { anonymousAccountId } from '../auth/account-write.service';
import { Account, Role } from '../auth/persistence/account.schema';
import { Session } from '../auth/persistence/session.schema';
import type { SignedInAccount } from '../auth/strategies/jwt.strategy';
import {
  AdministratorAccess,
  administratorLock,
} from '../back-office/persistence/administrator-access.schema';
import type { AllConfigType } from '../config/config.type';
import { MediaQuota } from '../media/persistence/media-quota.schema';
import {
  MediaAccessStatus,
  MediaUpload,
  ProcessingStatus,
} from '../media/persistence/media-upload.schema';
import { AccountDeletionReceiptDto } from './dto/delete-account.dto';
import { AccountDeletion } from './persistence/account-deletion.schema';
import { Material, MaterialRevision } from './persistence/material.schema';
import { PublishingOutboxEvent } from './persistence/publishing-event.schema';
import { SavedMaterial } from './persistence/saved-material.schema';
import {
  MaterialTranslation,
  TranslationProposal,
  TranslationProposalStatus,
  TranslationRevision,
} from './persistence/translation.schema';

@Injectable()
export class AccountDeletionService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Account.name) private readonly accounts: Model<Account>,
    @InjectModel(Session.name) private readonly sessions: Model<Session>,
    @InjectModel(AdministratorAccess.name)
    private readonly administrators: Model<AdministratorAccess>,
    @InjectModel(AccountDeletion.name)
    private readonly deletions: Model<AccountDeletion>,
    @InjectModel(Material.name) private readonly materials: Model<Material>,
    @InjectModel(MaterialRevision.name)
    private readonly revisions: Model<MaterialRevision>,
    @InjectModel(MaterialTranslation.name)
    private readonly slots: Model<MaterialTranslation>,
    @InjectModel(TranslationProposal.name)
    private readonly proposals: Model<TranslationProposal>,
    @InjectModel(TranslationRevision.name)
    private readonly translations: Model<TranslationRevision>,
    @InjectModel(SavedMaterial.name)
    private readonly bookmarks: Model<SavedMaterial>,
    @InjectModel(MediaUpload.name) private readonly uploads: Model<MediaUpload>,
    @InjectModel(MediaQuota.name) private readonly quotas: Model<MediaQuota>,
    @InjectModel(PublishingOutboxEvent.name)
    private readonly outbox: Model<PublishingOutboxEvent>,
    private readonly config: ConfigService<AllConfigType>,
  ) {}

  async remove(
    principal: SignedInAccount,
    password: string,
  ): Promise<AccountDeletionReceiptDto> {
    const id = principal.profile.id;
    const candidate = await this.accounts
      .findOne({ _id: id, ...availableAccount() })
      .select('+passwordHash')
      .exec();
    if (!candidate) throw new UnauthorizedException();
    if (!(await bcrypt.compare(password, candidate.passwordHash))) {
      throw new UnprocessableEntityException({
        code: 'account_deletion_password_invalid',
      });
    }
    const reference = uuidv7();
    return this.connection.transaction(
      async (session) => {
        const completed = await this.deletions
          .findById(id)
          .session(session)
          .exec();
        if (completed)
          return {
            reference: completed.reference,
            filesPending: completed.filesPending,
          };

        const account = await this.accounts
          .findOneAndDelete({
            _id: id,
            passwordHash: candidate.passwordHash,
            authVersion: candidate.authVersion,
            ...availableAccount(),
          })
          .session(session)
          .exec();
        if (!account) throw new UnauthorizedException();
        const now = new Date();
        await this.requireSession(account, principal.sessionId, now, session);
        if (account.role === Role.Administrator) {
          await this.administrators
            .updateOne(
              { _id: administratorLock },
              { $inc: { version: 1 } },
              { upsert: true, session },
            )
            .exec();
          const active = await this.accounts
            .countDocuments({
              role: Role.Administrator,
              ...availableAccount(now),
            })
            .session(session)
            .exec();
          if (!active)
            throw new ConflictException({ code: 'last_active_admin' });
        }

        const filesPending = await this.removeAccountData(id, now, session);
        await this.deletions.create(
          [{ _id: id, reference, completedAt: now, filesPending }],
          { session },
        );
        return { reference, filesPending };
      },
      { readConcern: { level: 'snapshot' } },
    );
  }

  // Maintenance entry point. The restore process calls this before starting HTTP.
  async reapply(marker: AccountDeletion): Promise<void> {
    await this.connection.transaction(
      async (session) => {
        await this.accounts
          .deleteOne({ _id: marker._id })
          .session(session)
          .exec();
        const filesPending = await this.removeAccountData(
          marker._id,
          new Date(),
          session,
        );
        await this.deletions
          .updateOne(
            { _id: marker._id },
            {
              $setOnInsert: {
                ...marker,
                filesPending: marker.filesPending || filesPending,
              },
            },
            { upsert: true, session },
          )
          .exec();
      },
      { readConcern: { level: 'snapshot' } },
    );
  }

  private async removeAccountData(
    id: string,
    now: Date,
    session: ClientSession,
  ): Promise<boolean> {
    await this.sessions.deleteMany({ accountId: id }).session(session).exec();
    await this.bookmarks.deleteMany({ accountId: id }).session(session).exec();
    await this.removeMaterialDrafts(id, now, session);
    await this.removeTranslationDrafts(id, session);
    return this.detachUploads(id, session);
  }

  private async requireSession(
    account: Account,
    sessionId: string,
    now: Date,
    session: ClientSession,
  ): Promise<void> {
    const current = await this.sessions
      .findOneAndDelete({
        _id: sessionId,
        accountId: account._id,
        authVersion: account.authVersion,
        expiresAt: { $gt: now },
      })
      .session(session)
      .exec();
    if (!current) throw new UnauthorizedException();
    if (
      (account.mfaEnabled || account.role === Role.Administrator) &&
      (!current.mfaVerifiedAt ||
        current.mfaVerifiedAt > now ||
        current.mfaVerifiedAt.getTime() <
          now.getTime() -
            this.config.getOrThrow('auth.mfaVerifiedMaxAgeMs', { infer: true }))
    ) {
      throw new ForbiddenException({ code: 'mfa_required' });
    }
  }

  private async removeMaterialDrafts(
    id: string,
    now: Date,
    session: ClientSession,
  ): Promise<void> {
    const materials = await this.materials
      .find({ authorId: id })
      .session(session)
      .exec();
    for (const material of materials) {
      if (!material.publishedRevisionNumber) {
        const slots = await this.slots
          .find({ materialId: material._id })
          .select('_id')
          .session(session)
          .exec();
        const translationId = { $in: slots.map(({ _id }) => _id) };
        await this.translations
          .deleteMany({ translationId })
          .session(session)
          .exec();
        await this.proposals
          .deleteMany({ translationId })
          .session(session)
          .exec();
        await this.slots
          .deleteMany({ materialId: material._id })
          .session(session)
          .exec();
        await this.revisions
          .deleteMany({ materialId: material._id })
          .session(session)
          .exec();
        await this.materials
          .deleteOne({ _id: material._id })
          .session(session)
          .exec();
        continue;
      }

      const working = material.workingRevisionNumber
        ? await this.revisions
            .findOne({
              materialId: material._id,
              revisionNumber: material.workingRevisionNumber,
            })
            .session(session)
            .exec()
        : null;
      const removeWorking = working?.createdByUserId === id;
      await this.materials
        .updateOne(
          { _id: material._id },
          {
            $set: { authorId: anonymousAccountId },
            $inc: { version: 1 },
            ...(removeWorking
              ? {
                  $unset: {
                    workingRevisionNumber: 1,
                    workingStatus: 1,
                    correctionNote: 1,
                    archivedFromWorkingStatus: 1,
                  },
                }
              : {}),
          },
          { session },
        )
        .exec();
      if (removeWorking) {
        await this.revisions
          .deleteMany({
            materialId: material._id,
            createdByUserId: id,
            revisionNumber: { $gt: material.publishedRevisionNumber },
          })
          .session(session)
          .exec();
      }
      await this.outbox.create(
        [
          {
            eventType: 'MaterialAuthorAnonymized',
            aggregateId: material._id,
            aggregateVersion: material.version + 1,
            payload: {
              materialId: material._id,
              version: material.version + 1,
            },
            occurredAt: now,
          },
        ],
        { session },
      );
    }
    await this.revisions
      .updateMany(
        { createdByUserId: id },
        { $set: { createdByUserId: anonymousAccountId } },
        { session },
      )
      .exec();
  }

  private async removeTranslationDrafts(
    id: string,
    session: ClientSession,
  ): Promise<void> {
    const proposals = await this.proposals
      .find({ contributorId: id })
      .session(session)
      .exec();
    for (const proposal of proposals) {
      const slot = await this.slots
        .findById(proposal.translationId)
        .session(session)
        .exec();
      const approved = slot?.publishedRevisionId
        ? await this.translations
            .findOne({
              _id: slot.publishedRevisionId,
              proposalId: proposal._id,
            })
            .session(session)
            .exec()
        : null;
      if (!approved) {
        await this.translations
          .deleteMany({ proposalId: proposal._id })
          .session(session)
          .exec();
        await this.proposals
          .deleteOne({ _id: proposal._id })
          .session(session)
          .exec();
        continue;
      }

      // Each anonymized proposal needs a distinct internal identity for the per-language unique index.
      await this.proposals
        .updateOne(
          { _id: proposal._id },
          {
            $set: {
              contributorId: proposal._id,
              latestRevisionId: approved._id,
              status: TranslationProposalStatus.Published,
            },
            $unset: { correctionNote: 1 },
            $inc: { version: 1 },
          },
          { session },
        )
        .exec();
      await this.translations
        .deleteMany({ proposalId: proposal._id, _id: { $ne: approved._id } })
        .session(session)
        .exec();
      await this.translations
        .updateOne(
          { _id: approved._id },
          { $set: { contributorId: proposal._id } },
          { session },
        )
        .exec();
    }
  }

  private async detachUploads(
    id: string,
    session: ClientSession,
  ): Promise<boolean> {
    const assets = await this.uploads
      .find({ accountId: id })
      .select('_id leaseExpiresAt inspectionLeaseExpiresAt')
      .session(session)
      .exec();
    let filesPending = false;
    for (const asset of assets) {
      const referenced = await this.revisions
        .exists({ 'content.mediaRefs.mediaId': asset._id })
        .session(session);
      const campaign = await this.connection
        .collection('ad_campaigns')
        .findOne(
          { 'creative.mediaAssetId': asset._id },
          { session, projection: { _id: 1 } },
        );
      const retain = referenced || campaign;
      const erasureAvailableAt = new Date(
        Math.max(
          Date.now(),
          asset.leaseExpiresAt?.getTime() ?? 0,
          asset.inspectionLeaseExpiresAt?.getTime() ?? 0,
        ) + 60_000,
      );
      if (!retain) filesPending = true;
      await this.uploads
        .updateOne(
          { _id: asset._id },
          {
            $set: {
              accountId: anonymousAccountId,
              sessionId: anonymousAccountId,
              quotaReserved: false,
              ...(retain
                ? {}
                : {
                    accessStatus: MediaAccessStatus.Removed,
                    erasureAvailableAt,
                    processingStatus: ProcessingStatus.Failed,
                  }),
            },
            $inc: {
              accessVersion: 1,
              ...(retain ? {} : { attemptVersion: 1 }),
            },
            ...(retain
              ? {}
              : {
                  $unset: {
                    alternativeText: 1,
                    rightsEvidence: 1,
                    creditLine: 1,
                    extractedText: 1,
                  },
                }),
          },
          { session },
        )
        .exec();
    }
    await this.quotas.deleteOne({ _id: id }).session(session).exec();
    return filesPending;
  }
}
