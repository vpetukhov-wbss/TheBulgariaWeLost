import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  STORY_LOCALE_CODES,
  normalizeLocaleCode,
  type StoryLocaleCode,
} from '../../locales/locale-registry';
import {
  MaterialBlockType,
  MaterialStatus,
  MaterialType,
  WorkingStatus,
  type MaterialDraft,
} from '../persistence/material.schema';

export enum MaterialTransition {
  SubmitForReview = 'SubmitForReview',
  StartReview = 'StartReview',
  RequestChanges = 'RequestChanges',
  Publish = 'Publish',
  Withdraw = 'Withdraw',
  Archive = 'Archive',
  RestoreFromArchive = 'RestoreFromArchive',
}

export class MaterialMediaReferenceDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  mediaId: string;

  @ApiProperty({ maxLength: 50 })
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  role: string;

  @ApiProperty({ minimum: 0, maximum: 1_000 })
  @IsInt()
  @Min(0)
  @Max(1_000)
  order: number;

  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  credit?: string;
}

export class MaterialRightsDto {
  @ApiProperty()
  @IsBoolean()
  publicDisplayAllowed: boolean;

  @ApiProperty({ maxLength: 2_000 })
  @IsString()
  @MinLength(3)
  @MaxLength(2_000)
  statement: string;
}

export class CreateMaterialDto {
  @ApiProperty({ enum: MaterialType })
  @IsEnum(MaterialType)
  type: MaterialType;

  @ApiProperty({ example: 'bg', enum: STORY_LOCALE_CODES })
  @Transform(({ value }) => normalizeLocaleCode(value, STORY_LOCALE_CODES))
  @IsIn(STORY_LOCALE_CODES)
  language: StoryLocaleCode;

  @ApiProperty({ minLength: 3, maxLength: 200 })
  @IsString()
  @MinLength(3)
  @Matches(/\S/)
  @MaxLength(200)
  title: string;
}

export class MaterialBlockDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id: string;

  @ApiProperty({ enum: MaterialBlockType })
  @IsEnum(MaterialBlockType)
  type: MaterialBlockType;

  @ApiProperty({ maxLength: 6_000 })
  @IsString()
  @MaxLength(6_000)
  text: string;
}

export class EpisodeChapterDto {
  @ApiProperty({ minimum: 0, maximum: 86_399 })
  @IsInt()
  @Min(0)
  @Max(86_399)
  startSeconds: number;

  @ApiProperty({ minLength: 1, maxLength: 160 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(160)
  title: string;
}

export class EpisodeDraftDto {
  @ApiPropertyOptional({ maxLength: 2_000 })
  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  youtubeUrl?: string;

  @ApiPropertyOptional({ maxLength: 30_000 })
  @IsOptional()
  @IsString()
  @MaxLength(30_000)
  transcript?: string;

  @ApiPropertyOptional({ type: [EpisodeChapterDto], maxItems: 100 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique((chapter: EpisodeChapterDto | null) => chapter?.startSeconds)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => EpisodeChapterDto)
  chapters?: EpisodeChapterDto[];
}

export class UpdateMaterialDraftDto {
  @ApiPropertyOptional({ type: EpisodeDraftDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => EpisodeDraftDto)
  episode?: EpisodeDraftDto;

  @ApiPropertyOptional({ minLength: 3, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  subtitle?: string;

  @ApiPropertyOptional({ maxLength: 1_000 })
  @IsOptional()
  @IsString()
  @MaxLength(1_000)
  summary?: string;

  @ApiPropertyOptional({ maxLength: 100_000 })
  @IsOptional()
  @IsString()
  @MaxLength(100_000)
  body?: string;

  @ApiPropertyOptional({ type: [MaterialBlockDto], maxItems: 40 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @ArrayUnique((block: MaterialBlockDto | null) => block?.id)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => MaterialBlockDto)
  blocks?: MaterialBlockDto[];

  @ApiPropertyOptional({ type: [String], maxItems: 100 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  categoryIds?: string[];

  @ApiPropertyOptional({ type: [String], maxItems: 100 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  topicIds?: string[];

  @ApiPropertyOptional({ type: [String], maxItems: 100 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  sourceIds?: string[];

  @ApiPropertyOptional({ type: [String], maxItems: 100 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('7', { each: true })
  placeIds?: string[];

  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: 9999,
    nullable: true,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(9999)
  historicalYear?: number | null;

  @ApiPropertyOptional({ type: [MaterialMediaReferenceDto], maxItems: 100 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => MaterialMediaReferenceDto)
  mediaRefs?: MaterialMediaReferenceDto[];

  @ApiPropertyOptional({ maxLength: 2_000 })
  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  provenance?: string;

  @ApiPropertyOptional({ type: MaterialRightsDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => MaterialRightsDto)
  rights?: MaterialRightsDto;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  changeSummary?: string;
}

export class TransitionMaterialDto {
  @ApiProperty({ enum: MaterialTransition })
  @IsEnum(MaterialTransition)
  action: MaterialTransition;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion: number;

  @ApiPropertyOptional({ minLength: 3, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason?: string;
}

export class SubmitAuthorMaterialDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion: number;

  @ApiPropertyOptional({
    description:
      'The author’s choice about publication on the archive YouTube channel. Omission grants no permission.',
  })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsBoolean()
  youtubePublicationAllowed?: boolean;
}

export class YoutubePublicationConsentDto {
  @ApiProperty()
  allowed: boolean;

  @ApiProperty({ minimum: 1 })
  revisionNumber: number;

  @ApiProperty({ format: 'date-time' })
  recordedAtUtc: string;

  @ApiProperty({ minimum: 1 })
  textVersion: number;
}

export class RestoreMaterialRevisionDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  revisionNumber: number;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion: number;

  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export class MaterialRevisionSummaryDto {
  @ApiProperty({ format: 'uuid' })
  materialId: string;

  @ApiProperty({ minimum: 1 })
  revisionNumber: number;

  @ApiProperty({ format: 'date-time' })
  createdAtUtc: string;

  @ApiProperty({ format: 'uuid' })
  createdByUserId: string;

  @ApiPropertyOptional()
  changeSummary?: string;

  @ApiPropertyOptional()
  restoredFromRevisionNumber?: number;
}

export class MaterialRevisionDetailDto extends MaterialRevisionSummaryDto {
  @ApiProperty({ type: Object })
  content: MaterialDraft;
}

export class MaterialDetailDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  slug: string;

  @ApiProperty({ enum: MaterialType })
  type: MaterialType;

  @ApiProperty()
  language: string;

  @ApiProperty({ format: 'uuid' })
  authorId: string;

  @ApiProperty({ enum: MaterialStatus })
  status: MaterialStatus;

  @ApiPropertyOptional({ enum: WorkingStatus })
  workingStatus?: WorkingStatus;

  @ApiPropertyOptional()
  workingRevisionNumber?: number;

  @ApiPropertyOptional()
  publishedRevisionNumber?: number;

  @ApiProperty()
  publicVisibility: boolean;

  @ApiProperty({ type: Object })
  draft: MaterialDraft;

  @ApiProperty({ type: [String] })
  allowedActions: string[];

  @ApiProperty({ type: [String] })
  publicationBlockers: string[];

  @ApiPropertyOptional({ maxLength: 500 })
  correctionNote?: string;

  @ApiPropertyOptional({ type: YoutubePublicationConsentDto })
  youtubePublicationConsent?: YoutubePublicationConsentDto;

  @ApiProperty({ minimum: 1 })
  version: number;

  @ApiProperty({ format: 'date-time' })
  updatedAtUtc: string;
}

export class MaterialSummaryDto {
  @ApiPropertyOptional()
  authorAnonymized?: boolean;

  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  title: string;

  @ApiPropertyOptional({ enum: MaterialType })
  type?: MaterialType;

  @ApiProperty({ enum: MaterialStatus })
  status: MaterialStatus;

  @ApiPropertyOptional({ enum: WorkingStatus })
  workingStatus?: WorkingStatus;

  @ApiProperty({ minimum: 1 })
  version: number;

  @ApiProperty({ format: 'date-time' })
  updatedAtUtc: string;
}

export class MaterialPageDto {
  @ApiProperty({ type: [MaterialSummaryDto] })
  items: MaterialSummaryDto[];

  @ApiPropertyOptional()
  nextCursor?: string;
}

export class MaterialRevisionPageDto {
  @ApiProperty({ type: [MaterialRevisionSummaryDto] })
  items: MaterialRevisionSummaryDto[];

  @ApiPropertyOptional()
  nextCursor?: string;
}

export class EpisodeSourceDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  title: string;

  @ApiPropertyOptional({ format: 'uri' })
  url?: string;

  @ApiPropertyOptional()
  reference?: string;
}

export class PublicEpisodeDto {
  @ApiPropertyOptional({ pattern: '^[A-Za-z0-9_-]{11}$' })
  youtubeVideoId?: string;

  @ApiProperty({ type: [EpisodeSourceDto] })
  sources: EpisodeSourceDto[];
}

export class ArchiveImageDto {
  @ApiProperty({ format: 'uuid' })
  assetId: string;

  @ApiProperty()
  alternativeText: string;

  @ApiPropertyOptional()
  creditLine?: string;
}

export class PublicMaterialDto {
  @ApiPropertyOptional({ type: [ArchiveImageDto] })
  images?: ArchiveImageDto[];

  @ApiPropertyOptional({ type: [EpisodeSourceDto] })
  sources?: EpisodeSourceDto[];

  @ApiPropertyOptional()
  authorAnonymized?: boolean;

  @ApiPropertyOptional({ type: PublicEpisodeDto })
  episode?: PublicEpisodeDto;

  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  slug: string;

  @ApiProperty({ enum: MaterialType })
  type: MaterialType;

  @ApiProperty()
  language: string;

  @ApiProperty()
  revisionNumber: number;

  @ApiProperty({ type: Object })
  content: MaterialDraft;
}
