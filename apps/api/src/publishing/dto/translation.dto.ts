import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsInt,
  IsObject,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  normalizeLocaleCode,
  STORY_LOCALE_CODES,
  type StoryLocaleCode,
} from '../../locales/locale-registry';
import { TranslationProposalStatus } from '../persistence/translation.schema';
import { UpdateMaterialDraftDto } from './material.dto';

const storyLocale = { enum: STORY_LOCALE_CODES, enumName: 'StoryLocaleCode' };
const maxVersion = Number.MAX_SAFE_INTEGER;

export class TranslationContentDto extends PickType(UpdateMaterialDraftDto, [
  'summary',
  'body',
  'blocks',
] as const) {
  @ApiProperty({ minLength: 3, maxLength: 200 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  title: string;
}

export class SaveTranslationDraftDto {
  @ApiProperty({ type: TranslationContentDto })
  @IsObject()
  @ValidateNested()
  @Type(() => TranslationContentDto)
  content: TranslationContentDto;

  @ApiPropertyOptional({ minimum: 1, maximum: maxVersion })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(maxVersion)
  sourceRevisionNumber?: number;
}

export class CreateTranslationProposalDto extends PickType(
  SaveTranslationDraftDto,
  ['content'] as const,
) {
  @ApiProperty(storyLocale)
  @Transform(({ value }) => normalizeLocaleCode(value, STORY_LOCALE_CODES))
  @IsIn(STORY_LOCALE_CODES)
  locale: StoryLocaleCode;

  @ApiProperty({ minimum: 1, maximum: maxVersion })
  @IsInt()
  @Min(1)
  @Max(maxVersion)
  sourceRevisionNumber: number;
}

export class PublishTranslationDto {
  @ApiProperty({ minimum: 0, maximum: maxVersion })
  @IsInt()
  @Min(0)
  @Max(maxVersion)
  expectedPublicationVersion: number;

  @ApiProperty({ minimum: 1, maximum: maxVersion })
  @IsInt()
  @Min(1)
  @Max(maxVersion)
  reviewedOriginalRevisionNumber: number;
}

export class TranslationProposalSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty(storyLocale)
  locale: StoryLocaleCode;

  @ApiProperty({ enum: TranslationProposalStatus })
  status: TranslationProposalStatus;

  @ApiProperty()
  version: number;

  @ApiProperty({ format: 'date-time' })
  updatedAtUtc: string;
}

export class TranslationProposalDetailDto extends TranslationProposalSummaryDto {
  @ApiProperty({ format: 'uuid' })
  materialId: string;

  @ApiProperty({ format: 'uuid' })
  contributorId: string;

  @ApiProperty()
  revisionNumber: number;

  @ApiProperty()
  sourceRevisionNumber: number;

  @ApiProperty()
  publicationVersion: number;

  @ApiPropertyOptional()
  currentOriginalRevisionNumber?: number;

  @ApiPropertyOptional({ maxLength: 500 })
  correctionNote?: string;

  @ApiProperty({ type: TranslationContentDto })
  content: TranslationContentDto;
}

export class TranslationProposalPageDto {
  @ApiProperty({ type: [TranslationProposalSummaryDto] })
  items: TranslationProposalSummaryDto[];
}

export class PublishedTranslationLanguagesDto {
  @ApiProperty({ ...storyLocale, isArray: true })
  locales: StoryLocaleCode[];
}

export class PublicTranslationDto {
  @ApiProperty({ format: 'uuid' })
  materialId: string;

  @ApiProperty()
  slug: string;

  @ApiProperty(storyLocale)
  locale: StoryLocaleCode;

  @ApiProperty()
  revisionNumber: number;

  @ApiProperty()
  sourceRevisionNumber: number;

  @ApiProperty({ type: TranslationContentDto })
  content: TranslationContentDto;
}

export class TranslationSourceDto {
  @ApiProperty({ format: 'uuid' })
  materialId: string;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  locale: string;

  @ApiProperty()
  revisionNumber: number;

  @ApiProperty({ type: TranslationContentDto })
  content: TranslationContentDto;
}

export class ContributorTranslationSourceDto extends TranslationSourceDto {
  @ApiProperty()
  owned: boolean;
}

const reviewStatuses = [
  TranslationProposalStatus.Submitted,
  TranslationProposalStatus.ChangesRequested,
  TranslationProposalStatus.Published,
] as const;
export type TranslationReviewStatus = (typeof reviewStatuses)[number];

export class ListTranslationReviewsDto {
  @ApiPropertyOptional({ enum: [...reviewStatuses] })
  @IsOptional()
  @IsIn(reviewStatuses)
  status?: TranslationReviewStatus;

  @ApiPropertyOptional(storyLocale)
  @IsOptional()
  @Transform(({ value }) => normalizeLocaleCode(value, STORY_LOCALE_CODES))
  @IsIn(STORY_LOCALE_CODES)
  locale?: StoryLocaleCode;

  @ApiPropertyOptional({ minimum: 1, maximum: 1_000_000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  page?: number;
}

export class TranslationReviewItemDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty(storyLocale)
  locale: StoryLocaleCode;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: [...reviewStatuses] })
  status: TranslationReviewStatus;
}

export class TranslationReviewPageDto {
  @ApiProperty({ type: [TranslationReviewItemDto] })
  items: TranslationReviewItemDto[];

  @ApiPropertyOptional()
  nextPage?: number;
}

export class TranslationComparisonDto {
  @ApiProperty({ type: TranslationProposalDetailDto })
  proposal: TranslationProposalDetailDto;

  @ApiProperty({ type: TranslationSourceDto })
  source: TranslationSourceDto;

  @ApiPropertyOptional({ type: TranslationSourceDto })
  currentSource?: TranslationSourceDto;

  @ApiPropertyOptional()
  contributorName?: string;
}

export class TranslationDecisionDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export class WithdrawTranslationDto extends TranslationDecisionDto {
  @ApiProperty({ minimum: 1, maximum: maxVersion })
  @IsInt()
  @Min(1)
  @Max(maxVersion)
  expectedPublicationVersion: number;
}
