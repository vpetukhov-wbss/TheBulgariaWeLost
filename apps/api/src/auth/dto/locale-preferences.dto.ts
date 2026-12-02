import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, ValidateIf } from 'class-validator';
import {
  DEFAULT_INTERFACE_LOCALE,
  INTERFACE_LOCALE_CODES,
  STORY_LOCALE_CODES,
  normalizeLocaleCode,
  type InterfaceLocaleCode,
  type StoryLocaleCode,
} from '../../locales/locale-registry';
import type { Account } from '../persistence/account.schema';

const interfaceLocaleSchema = {
  enum: [...INTERFACE_LOCALE_CODES],
  enumName: 'InterfaceLocaleCode',
};
const readingLocaleSchema = {
  type: String,
  oneOf: [
    { type: 'string', enum: STORY_LOCALE_CODES },
    { type: 'string', nullable: true, enum: [null] },
  ],
  description: 'Null means read the original when no language is selected.',
};

export class LocalePreferencesDto {
  @ApiProperty(interfaceLocaleSchema)
  interfaceLocale: InterfaceLocaleCode;

  @ApiProperty(readingLocaleSchema)
  readingLocale: StoryLocaleCode | null;

  static fromAccount(account: Account): LocalePreferencesDto {
    return {
      interfaceLocale: account.interfaceLocale ?? DEFAULT_INTERFACE_LOCALE,
      readingLocale: account.readingLocale ?? null,
    };
  }
}

export class UpdateLocalePreferencesDto {
  @ApiPropertyOptional(interfaceLocaleSchema)
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @Transform(({ value }) => normalizeLocaleCode(value, INTERFACE_LOCALE_CODES))
  @IsIn(INTERFACE_LOCALE_CODES)
  interfaceLocale?: InterfaceLocaleCode;

  @ApiPropertyOptional(readingLocaleSchema)
  @ValidateIf(
    (_object, value: unknown) => value !== undefined && value !== null,
  )
  @Transform(({ value }) => normalizeLocaleCode(value, STORY_LOCALE_CODES))
  @IsIn(STORY_LOCALE_CODES)
  readingLocale?: StoryLocaleCode | null;
}
