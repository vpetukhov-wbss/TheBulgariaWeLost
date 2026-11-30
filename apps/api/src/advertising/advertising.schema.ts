import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { uuidv7 } from 'uuidv7';
import { Placement, ReviewStatus, type Creative } from './advertising.dto';

@Schema({ collection: 'advertisers', versionKey: false })
export class AdvertiserRecord {
  @Prop({ type: String, default: uuidv7 }) _id: string;
  @Prop({ required: true }) name: string;
  @Prop({ required: true }) contact: string;
  @Prop({ required: true }) active: boolean;
  @Prop({ default: 1 }) version: number;
}
export const AdvertiserSchema = SchemaFactory.createForClass(AdvertiserRecord);
AdvertiserSchema.index({ name: 1, _id: 1 });

@Schema({ collection: 'ad_campaigns', versionKey: false })
export class CampaignRecord {
  @Prop({ type: String, default: uuidv7 }) _id: string;
  @Prop({ required: true }) advertiserId: string;
  @Prop({ required: true }) name: string;
  @Prop({ type: String, enum: Placement, required: true }) placement: Placement;
  @Prop({ type: String }) contextId?: string | null;
  @Prop({ required: true }) startsAt: Date;
  @Prop({ required: true }) endsAt: Date;
  @Prop({ type: Object }) creative?: Creative | null;
  @Prop({ type: String, enum: ReviewStatus, default: ReviewStatus.Draft })
  reviewStatus: ReviewStatus;
  @Prop({ default: 1 }) version: number;
}
export const CampaignSchema = SchemaFactory.createForClass(CampaignRecord);
CampaignSchema.index({
  placement: 1,
  contextId: 1,
  reviewStatus: 1,
  startsAt: -1,
  _id: 1,
});

@Schema({ collection: 'ad_daily_metrics', versionKey: false })
export class MetricRecord {
  @Prop({ type: String }) _id: string;
  @Prop({ required: true }) campaignId: string;
  @Prop({ required: true }) day: string;
  @Prop({ type: String, enum: Placement, required: true }) placement: Placement;
  @Prop({ default: 0 }) impressions: number;
  @Prop({ default: 0 }) clicks: number;
}
export const MetricSchema = SchemaFactory.createForClass(MetricRecord);
MetricSchema.index({ campaignId: 1, day: 1, placement: 1 }, { unique: true });

@Schema({ collection: 'ad_interaction_receipts', versionKey: false })
export class InteractionReceipt {
  @Prop({ type: String }) _id: string;
  @Prop({ required: true }) expiresAt: Date;
}
export const InteractionReceiptSchema =
  SchemaFactory.createForClass(InteractionReceipt);
InteractionReceiptSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
