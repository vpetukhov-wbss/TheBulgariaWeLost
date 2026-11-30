import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export enum Placement {
  Home = 'Home',
  Topic = 'Topic',
  Category = 'Category',
  Episode = 'Episode',
}
export enum ReviewStatus {
  Draft = 'Draft',
  InReview = 'InReview',
  Approved = 'Approved',
  Stopped = 'Stopped',
}
export enum CampaignAction {
  SubmitForReview = 'SubmitForReview',
  Approve = 'Approve',
  Stop = 'Stop',
}
export enum Interaction {
  Impression = 'Impression',
  Click = 'Click',
}

export class AdvertiserInput {
  @ApiProperty({ maxLength: 160 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(160)
  name: string;

  @ApiProperty({ maxLength: 320 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(320)
  contact: string;

  @ApiProperty()
  @IsBoolean()
  active: boolean;
}
export class Advertiser extends AdvertiserInput {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  version: number;
}
export class AdvertiserUpdate extends AdvertiserInput {
  @ApiProperty()
  @IsInt()
  @Min(1)
  expectedVersion: number;
}

export class PlacementContext {
  @ApiProperty({ enum: Placement })
  @IsEnum(Placement)
  placement: Placement;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  contextId?: string;
}

export class Creative {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('7')
  mediaAssetId: string;

  @ApiProperty({ maxLength: 180 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(180)
  text: string;

  @ApiProperty({ maxLength: 2048 })
  @IsString()
  @MaxLength(2048)
  destinationUrl: string;
}
export class CampaignInput extends PlacementContext {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('7')
  advertiserId: string;

  @ApiProperty({ maxLength: 160 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(160)
  name: string;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  @Matches(/T.*Z$/)
  startsAtUtc: string;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  @Matches(/T.*Z$/)
  endsAtUtc: string;

  @ApiPropertyOptional({ type: Creative })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => Creative)
  creative?: Creative;
}
export class Campaign extends CampaignInput {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ enum: ReviewStatus })
  reviewStatus: ReviewStatus;

  @ApiProperty()
  version: number;
}
export class CampaignUpdate extends CampaignInput {
  @ApiProperty()
  @IsInt()
  @Min(1)
  expectedVersion: number;
}
export class CampaignTransition {
  @ApiProperty({ enum: CampaignAction })
  @IsEnum(CampaignAction)
  action: CampaignAction;

  @ApiProperty()
  @IsInt()
  @Min(1)
  expectedVersion: number;
}
export class AdInteraction {
  @ApiProperty({ enum: Interaction })
  @IsEnum(Interaction)
  event: Interaction;

  @ApiProperty({ maxLength: 2048 })
  @IsString()
  @MaxLength(2048)
  grant: string;
}
export class PublicAd extends Creative {
  @ApiProperty()
  grant: string;
}
export class AdPlacementResult {
  @ApiPropertyOptional({ type: PublicAd })
  ad?: PublicAd;
}
export class AdDailyMetric {
  @ApiProperty({ format: 'date' })
  day: string;

  @ApiProperty({ enum: Placement })
  placement: Placement;

  @ApiProperty()
  impressions: number;

  @ApiProperty()
  clicks: number;
}
export class MetricRange {
  @ApiProperty({ format: 'date' })
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from: string;

  @ApiProperty({ format: 'date' })
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to: string;
}
