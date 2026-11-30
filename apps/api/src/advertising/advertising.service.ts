import {
  Injectable,
  NotFoundException,
  PreconditionFailedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, mongo, type ClientSession } from 'mongoose';
import { randomUUID } from 'node:crypto';
import type { SignedInAccount } from '../auth/strategies/jwt.strategy';
import {
  AuditOutcome,
  AuditTargetType,
} from '../back-office/audit-event.types';
import { CatalogService } from '../catalog/catalog.service';
import type { AllConfigType } from '../config/config.type';
import {
  MediaAccessStatus,
  MediaUpload,
  ProcessingStatus,
  UploadPurpose,
  UploadStatus,
} from '../media/persistence/media-upload.schema';
import { PublishingAuditEvent } from '../publishing/persistence/publishing-event.schema';
import { PublishingService } from '../publishing/publishing.service';
import {
  CampaignAction,
  Interaction,
  Placement,
  ReviewStatus,
  type AdInteraction,
  type Advertiser,
  type AdvertiserInput,
  type AdvertiserUpdate,
  type Campaign,
  type CampaignInput,
  type CampaignTransition,
  type CampaignUpdate,
  type MetricRange,
  type PlacementContext,
  type PublicAd,
} from './advertising.dto';
import {
  AdvertiserRecord,
  CampaignRecord,
  InteractionReceipt,
  MetricRecord,
} from './advertising.schema';

type Actor = { user: SignedInAccount; correlationId: string };
interface DeliveryClaims {
  purpose: 'campaign-delivery';
  campaignId: string;
  version: number;
  assetId: string;
  accessVersion: number;
  nonce: string;
  exp: number;
}

function campaignView(record: CampaignRecord): Campaign {
  return {
    id: record._id,
    name: record.name,
    advertiserId: record.advertiserId,
    placement: record.placement,
    ...(record.contextId ? { contextId: record.contextId } : {}),
    startsAtUtc: record.startsAt.toISOString(),
    endsAtUtc: record.endsAt.toISOString(),
    ...(record.creative ? { creative: record.creative } : {}),
    reviewStatus: record.reviewStatus,
    version: record.version,
  };
}
function advertiserView(record: AdvertiserRecord): Advertiser {
  return {
    id: record._id,
    name: record.name,
    contact: record.contact,
    active: record.active,
    version: record.version,
  };
}

@Injectable()
export class AdvertisingService {
  constructor(
    @InjectModel(AdvertiserRecord.name)
    private readonly advertisers: Model<AdvertiserRecord>,
    @InjectModel(CampaignRecord.name)
    private readonly campaigns: Model<CampaignRecord>,
    @InjectModel(MetricRecord.name) private readonly daily: Model<MetricRecord>,
    @InjectModel(InteractionReceipt.name)
    private readonly receipts: Model<InteractionReceipt>,
    @InjectModel(MediaUpload.name) private readonly media: Model<MediaUpload>,
    @InjectModel(PublishingAuditEvent.name)
    private readonly audit: Model<PublishingAuditEvent>,
    @InjectConnection() private readonly connection: Connection,
    private readonly jwt: JwtService,
    private readonly config: ConfigService<AllConfigType>,
    private readonly catalog: CatalogService,
    private readonly publishing: PublishingService,
  ) {}

  async listAdvertisers() {
    return (
      await this.advertisers.find().sort({ name: 1, _id: 1 }).limit(200).exec()
    ).map(advertiserView);
  }
  async advertiser(id: string) {
    return advertiserView(
      this.found(await this.advertisers.findById(id).exec()),
    );
  }
  async createAdvertiser(input: AdvertiserInput, actor: Actor) {
    return this.connection.transaction(async (session) => {
      const [created] = await this.advertisers.create(
        [
          {
            name: input.name.trim(),
            contact: input.contact.trim(),
            active: input.active,
          },
        ],
        { session },
      );
      await this.record(created!, 'AdvertiserCreated', actor, session);
      return advertiserView(created!);
    });
  }
  async updateAdvertiser(id: string, input: AdvertiserUpdate, actor: Actor) {
    return this.connection.transaction(async (session) => {
      const current = this.found(
        await this.advertisers.findById(id).session(session).exec(),
      );
      this.requireVersion(current.version, input.expectedVersion);
      const updated = this.found(
        await this.advertisers
          .findByIdAndUpdate(
            id,
            {
              $set: {
                name: input.name.trim(),
                contact: input.contact.trim(),
                active: input.active,
              },
              $inc: { version: 1 },
            },
            { new: true, session },
          )
          .exec(),
      );
      await this.record(updated, 'AdvertiserUpdated', actor, session);
      return advertiserView(updated);
    });
  }

  async listCampaigns() {
    return (
      await this.campaigns.find().sort({ _id: -1 }).limit(200).exec()
    ).map(campaignView);
  }
  async campaign(id: string) {
    return campaignView(this.found(await this.campaigns.findById(id).exec()));
  }
  async createCampaign(input: CampaignInput, actor: Actor) {
    return this.connection.transaction(async (session) => {
      const [created] = await this.campaigns.create(
        [await this.fields(input, session)],
        { session },
      );
      await this.record(created!, 'CampaignCreated', actor, session);
      return campaignView(created!);
    });
  }
  async updateCampaign(id: string, input: CampaignUpdate, actor: Actor) {
    return this.connection.transaction(async (session) => {
      const current = this.found(
        await this.campaigns.findById(id).session(session).exec(),
      );
      this.requireVersion(current.version, input.expectedVersion);
      if (current.reviewStatus === ReviewStatus.Stopped)
        this.invalid('campaign_stopped');
      const fields = await this.fields(input, session);
      const reviewStatus =
        current.reviewStatus === ReviewStatus.Approved
          ? ReviewStatus.InReview
          : current.reviewStatus;
      return this.writeCampaign(
        current,
        { ...fields, reviewStatus },
        'CampaignUpdated',
        actor,
        session,
      );
    });
  }
  async transition(id: string, input: CampaignTransition, actor: Actor) {
    return this.connection.transaction(async (session) => {
      const current = this.found(
        await this.campaigns.findById(id).session(session).exec(),
      );
      this.requireVersion(current.version, input.expectedVersion);
      const next = {
        [ReviewStatus.Draft]: {
          SubmitForReview: ReviewStatus.InReview,
          Stop: ReviewStatus.Stopped,
        },
        [ReviewStatus.InReview]: {
          Approve: ReviewStatus.Approved,
          Stop: ReviewStatus.Stopped,
        },
        [ReviewStatus.Approved]: { Stop: ReviewStatus.Stopped },
        [ReviewStatus.Stopped]: {},
      } satisfies Record<
        ReviewStatus,
        Partial<Record<CampaignAction, ReviewStatus>>
      >;
      const allowed: Partial<Record<CampaignAction, ReviewStatus>> =
        next[current.reviewStatus];
      const reviewStatus = allowed[input.action];
      if (!reviewStatus) this.invalid('campaign_transition_invalid');
      if (
        reviewStatus !== ReviewStatus.Stopped &&
        !(await this.deliverable(current, session))
      ) {
        this.invalid('campaign_review_requirements');
      }
      return this.writeCampaign(
        current,
        { reviewStatus },
        'Campaign' + input.action,
        actor,
        session,
      );
    });
  }

  async select(context: PlacementContext): Promise<PublicAd | null> {
    const now = new Date();
    const records = this.campaigns
      .find({
        placement: context.placement,
        contextId: context.contextId ?? null,
        reviewStatus: ReviewStatus.Approved,
        startsAt: { $lte: now },
        endsAt: { $gt: now },
      })
      .sort({ startsAt: -1, _id: 1 })
      .cursor();
    for await (const record of records) {
      const asset = await this.deliverable(record);
      if (!asset || !record.creative) continue;
      const grant = await this.jwt.signAsync(
        {
          purpose: 'campaign-delivery',
          campaignId: record._id,
          version: record.version,
          assetId: asset._id,
          accessVersion: asset.accessVersion,
          nonce: randomUUID(),
        },
        {
          secret: this.secret(),
          algorithm: 'HS256',
          audience: 'campaign-delivery',
          expiresIn: 900,
        },
      );
      return { ...record.creative, grant };
    }
    return null;
  }

  async authorizePreview(assetId: string, grant: string) {
    const claims = await this.claims(grant);
    if (claims?.assetId !== assetId) return;
    return (await this.resolve(claims))?.asset;
  }

  async count(input: AdInteraction, retry = true) {
    const claims = await this.claims(input.grant);
    if (!claims) return;
    const receiptId = claims.nonce + ':' + input.event;
    try {
      await this.connection.transaction(async (session) => {
        const active = await this.resolve(claims, session);
        if (!active) return;
        await this.receipts.create(
          [{ _id: receiptId, expiresAt: new Date(claims.exp * 1000) }],
          { session },
        );
        const { campaign } = active;
        const day = new Date().toISOString().slice(0, 10);
        const key = {
          campaignId: campaign._id,
          placement: campaign.placement,
          day,
        };
        await this.daily
          .updateOne(
            { _id: [key.campaignId, key.placement, day].join(':') },
            {
              $setOnInsert: key,
              $inc:
                input.event === Interaction.Impression
                  ? { impressions: 1 }
                  : { clicks: 1 },
            },
            { upsert: true, session, setDefaultsOnInsert: false },
          )
          .exec();
      });
    } catch (error) {
      if (!(error instanceof mongo.MongoServerError && error.code === 11000))
        throw error;
      // A duplicate receipt is a retry. A concurrent first upsert is safe to retry once.
      if (await this.receipts.exists({ _id: receiptId })) return;
      if (!retry) throw error;
      await this.count(input, false);
    }
  }

  async metrics(id: string, range: MetricRange) {
    this.found(await this.campaigns.findById(id).select('_id').exec());
    const span = (Date.parse(range.to) - Date.parse(range.from)) / 86_400_000;
    if (!Number.isFinite(span) || span < 0 || span >= 366)
      this.invalid('campaign_report_range');
    const rows = await this.daily
      .find({ campaignId: id, day: { $gte: range.from, $lte: range.to } })
      .sort({ day: 1, placement: 1 })
      .exec();
    return rows.map(({ day, placement, impressions, clicks }) => ({
      day,
      placement,
      impressions: impressions ?? 0,
      clicks: clicks ?? 0,
    }));
  }

  private async fields(input: CampaignInput, session: ClientSession) {
    this.found(
      await this.advertisers
        .findById(input.advertiserId)
        .session(session)
        .exec(),
    );
    const startsAt = new Date(input.startsAtUtc);
    const endsAt = new Date(input.endsAtUtc);
    if (!(startsAt < endsAt)) this.invalid('campaign_invalid_period');
    if ((input.placement === Placement.Home) === Boolean(input.contextId))
      this.invalid('campaign_invalid_context');
    let creative;
    if (input.creative) {
      const destination = URL.canParse(input.creative.destinationUrl)
        ? new URL(input.creative.destinationUrl)
        : undefined;
      if (
        destination?.protocol !== 'https:' ||
        destination.username ||
        destination.password
      ) {
        this.invalid('campaign_invalid_destination');
      }
      creative = {
        mediaAssetId: input.creative.mediaAssetId,
        text: input.creative.text.trim(),
        destinationUrl: destination.href,
      };
    }
    return {
      name: input.name.trim(),
      advertiserId: input.advertiserId,
      placement: input.placement,
      contextId: input.contextId ?? null,
      startsAt,
      endsAt,
      creative: creative ?? null,
    };
  }

  private async deliverable(record: CampaignRecord, session?: ClientSession) {
    if (!record.creative || record.endsAt <= new Date()) return;
    const advertiser = await this.advertisers
      .exists({ _id: record.advertiserId, active: true })
      .session(session ?? null);
    if (!advertiser) return;
    if (record.placement !== Placement.Home) {
      if (!record.contextId) return;
      if (record.placement === Placement.Episode) {
        try {
          if (
            (await this.publishing.publicById(record.contextId, session))
              .type !== 'Episode'
          )
            return;
        } catch (error) {
          if (error instanceof NotFoundException) return;
          throw error;
        }
      } else if (
        !(await this.catalog.authorSelectionValid(
          record.placement === Placement.Topic ? 'topicIds' : 'categoryIds',
          [record.contextId],
          session,
        ))
      )
        return;
    }
    return this.media
      .findOne({
        _id: record.creative.mediaAssetId,
        purpose: UploadPurpose.AdvertisementCreative,
        status: UploadStatus.Completed,
        processingStatus: ProcessingStatus.Ready,
        accessStatus: MediaAccessStatus.Active,
        rightsEvidence: /\S/,
        contentType: { $in: ['image/jpeg', 'image/png', 'image/webp'] },
        previewContentType: { $in: ['image/jpeg', 'image/png', 'image/webp'] },
        previewLength: { $gt: 0 },
        previewFileKey: { $type: 'string' },
        previewStorageLocationId: { $type: 'string' },
      })
      .session(session ?? null)
      .exec();
  }

  private async resolve(claims: DeliveryClaims, session?: ClientSession) {
    const now = new Date();
    const campaign = await this.campaigns
      .findOne({
        _id: claims.campaignId,
        version: claims.version,
        reviewStatus: ReviewStatus.Approved,
        startsAt: { $lte: now },
        endsAt: { $gt: now },
      })
      .session(session ?? null)
      .exec();
    if (!campaign || campaign.creative?.mediaAssetId !== claims.assetId) return;
    const asset = await this.deliverable(campaign, session);
    if (asset?.accessVersion !== claims.accessVersion) return;
    return { campaign, asset };
  }

  private async claims(grant: string): Promise<DeliveryClaims | undefined> {
    try {
      const claims = await this.jwt.verifyAsync<DeliveryClaims>(grant, {
        secret: this.secret(),
        algorithms: ['HS256'],
        audience: 'campaign-delivery',
      });
      return claims.purpose === 'campaign-delivery' ? claims : undefined;
    } catch {
      return undefined;
    }
  }

  private secret() {
    return this.config.getOrThrow('media.readGrantSecret', { infer: true });
  }

  private async writeCampaign(
    current: CampaignRecord,
    fields: object,
    action: string,
    actor: Actor,
    session: ClientSession,
  ) {
    const updated = this.found(
      await this.campaigns
        .findByIdAndUpdate(
          current._id,
          { $set: fields, $inc: { version: 1 } },
          { new: true, session },
        )
        .exec(),
    );
    await this.record(updated, action, actor, session);
    return campaignView(updated);
  }

  private async record(
    record: { _id: string; version: number },
    action: string,
    actor: Actor,
    session: ClientSession,
  ) {
    await this.audit.create(
      [
        {
          actorId: actor.user.profile.id,
          actorRole: actor.user.profile.role,
          correlationId: actor.correlationId,
          targetType: AuditTargetType.Advertising,
          targetId: record._id,
          targetVersion: record.version,
          action,
          outcome: AuditOutcome.Succeeded,
          occurredAt: new Date(),
        },
      ],
      { session },
    );
  }

  private requireVersion(current: number, expected: number) {
    if (current !== expected)
      throw new PreconditionFailedException({ code: 'version_conflict' });
  }

  private found<T>(value: T | null): T {
    if (value === null)
      throw new NotFoundException({ code: 'advertising_record_not_found' });
    return value;
  }

  private invalid(code: string): never {
    throw new UnprocessableEntityException({ code });
  }
}
