import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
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
