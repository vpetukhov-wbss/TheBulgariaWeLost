import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import {
  DEFAULT_INTERFACE_LOCALE,
  INTERFACE_LOCALE_CODES,
  STORY_LOCALE_CODES,
  STORY_LOCALES,
  type InterfaceLocaleCode,
  type StoryLocale,
  type StoryLocaleCode,
} from './locale-registry';

class StoryLocaleDto {
  @ApiProperty({ enum: STORY_LOCALE_CODES, enumName: 'StoryLocaleCode' })
  code: StoryLocaleCode;

  @ApiProperty({ example: 'Български' })
  nativeName: string;

  @ApiProperty({ enum: ['ltr', 'rtl'] })
  direction: StoryLocale['direction'];
}

class LocaleRegistryDto {
  @ApiProperty({ type: [StoryLocaleDto] })
  storyLocales: readonly StoryLocaleDto[];

  @ApiProperty({
    enum: [...INTERFACE_LOCALE_CODES],
    enumName: 'InterfaceLocaleCode',
    isArray: true,
  })
  interfaceLocales: readonly InterfaceLocaleCode[];

  @ApiProperty({
    enum: [...INTERFACE_LOCALE_CODES],
    enumName: 'InterfaceLocaleCode',
    default: DEFAULT_INTERFACE_LOCALE,
  })
  defaultInterfaceLocale: InterfaceLocaleCode;
}

@ApiTags('Locales')
@Controller({ path: 'locales', version: '1' })
export class LocalesController {
  @Get()
  @ApiOkResponse({ type: LocaleRegistryDto })
  registry(): LocaleRegistryDto {
    return {
      storyLocales: STORY_LOCALES,
      interfaceLocales: INTERFACE_LOCALE_CODES,
      defaultInterfaceLocale: DEFAULT_INTERFACE_LOCALE,
    };
  }
}
