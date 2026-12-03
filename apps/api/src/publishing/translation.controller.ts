import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { SignedInAccount } from '../auth/strategies/jwt.strategy';
import { BackOfficeGuard } from '../back-office/back-office.guard';
import {
  normalizeLocaleCode,
  STORY_LOCALE_CODES,
} from '../locales/locale-registry';
import type { RequestWithUser } from '../utils/types/request-with-user.type';
import {
  ContributorTranslationSourceDto,
  CreateTranslationProposalDto,
  ListTranslationReviewsDto,
  PublishedTranslationLanguagesDto,
  PublicTranslationDto,
  PublishTranslationDto,
  SaveTranslationDraftDto,
  TranslationComparisonDto,
  TranslationDecisionDto,
  TranslationProposalDetailDto,
  TranslationProposalPageDto,
  TranslationReviewPageDto,
  WithdrawTranslationDto,
} from './dto/translation.dto';
import { PublishingService } from './publishing.service';
import { TranslationService } from './translation.service';

type TranslationRequest = RequestWithUser<SignedInAccount>;
const proposalResource = 'translation-proposal';
enum ReviewView {
  Current = 'current',
  Published = 'published',
}

function withProposalEtag(
  response: Response,
  detail: TranslationProposalDetailDto,
) {
  response.setHeader('ETag', PublishingService.etag(detail, proposalResource));
  return detail;
}

@ApiTags('Translations')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'))
@Controller({ path: 'author', version: '1' })
export class ContributorTranslationsController {
  constructor(private readonly translations: TranslationService) {}

  @Get('materials/:materialId/translation-source')
  @ApiOkResponse({ type: ContributorTranslationSourceDto })
  source(
    @Param('materialId', ParseUUIDPipe) materialId: string,
    @Req() request: TranslationRequest,
  ): Promise<ContributorTranslationSourceDto> {
    return this.translations.contributorSource(
      materialId,
      request.user.profile.id,
    );
  }

  @Get('materials/:materialId/translation-proposals')
  @ApiOkResponse({ type: TranslationProposalPageDto })
  async list(
    @Param('materialId', ParseUUIDPipe) materialId: string,
    @Req() request: TranslationRequest,
  ): Promise<TranslationProposalPageDto> {
    return {
      items: await this.translations.listMine(
        materialId,
        request.user.profile.id,
      ),
    };
  }

  @Post('materials/:materialId/translation-proposals')
  @ApiCreatedResponse({ type: TranslationProposalDetailDto })
  async create(
    @Param('materialId', ParseUUIDPipe) materialId: string,
    @Req() request: TranslationRequest,
    @Body() dto: CreateTranslationProposalDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const detail = await this.translations.create(
      materialId,
      request.user.profile.id,
      dto,
    );
    response.location(`/api/v1/author/translation-proposals/${detail.id}`);
    return withProposalEtag(response, detail);
  }

  @Get('translation-proposals/:id')
  @ApiOkResponse({ type: TranslationProposalDetailDto })
  async get(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: TranslationRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    return withProposalEtag(
      response,
      await this.translations.getMine(id, request.user.profile.id),
    );
  }

  @Put('translation-proposals/:id')
  @ApiHeader({ name: 'If-Match', required: true })
  @ApiOkResponse({ type: TranslationProposalDetailDto })
  async save(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: TranslationRequest,
    @Headers('if-match') tag: string | undefined,
    @Body() dto: SaveTranslationDraftDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const version = PublishingService.versionFromEtag(
      id,
      tag,
      proposalResource,
    );
    return withProposalEtag(
      response,
      await this.translations.save(id, request.user.profile.id, version, dto),
    );
  }

  @Post('translation-proposals/:id/submissions')
  @HttpCode(200)
  @ApiHeader({ name: 'If-Match', required: true })
  @ApiOkResponse({ type: TranslationProposalDetailDto })
  async submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: TranslationRequest,
    @Headers('if-match') tag: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const version = PublishingService.versionFromEtag(
      id,
      tag,
      proposalResource,
    );
    return withProposalEtag(
      response,
      await this.translations.submit(id, request.user.profile.id, version),
    );
  }
}

@ApiTags('Translations')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), BackOfficeGuard)
@Controller({
  path: 'admin/v1/translation-proposals',
  version: VERSION_NEUTRAL,
})
export class EditorialTranslationsController {
  constructor(private readonly translations: TranslationService) {}

  @Get()
  @ApiOkResponse({ type: TranslationReviewPageDto })
  queue(
    @Query() dto: ListTranslationReviewsDto,
  ): Promise<TranslationReviewPageDto> {
    return this.translations.reviewQueue(dto);
  }

  @Get(':id')
  @ApiOkResponse({ type: TranslationProposalDetailDto })
  async get(
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    return withProposalEtag(response, await this.translations.review(id));
  }

  @Get(':id/comparison')
  @ApiQuery({ name: 'view', enum: ReviewView, required: false })
  @ApiOkResponse({ type: TranslationComparisonDto })
  async comparison(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('view', new ParseEnumPipe(ReviewView, { optional: true }))
    view: ReviewView | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<TranslationComparisonDto> {
    const result = await this.translations.comparison(
      id,
      view === ReviewView.Published,
    );
    withProposalEtag(response, result.proposal);
    return result;
  }

  @Post(':id/change-requests')
  @HttpCode(200)
  @ApiHeader({ name: 'If-Match', required: true })
  @ApiOkResponse({ type: TranslationProposalDetailDto })
  async requestChanges(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: TranslationRequest,
    @Headers('if-match') tag: string | undefined,
    @Body() dto: TranslationDecisionDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const version = PublishingService.versionFromEtag(
      id,
      tag,
      proposalResource,
    );
    return withProposalEtag(
      response,
      await this.translations.requestChanges(
        id,
        request.user,
        version,
        dto,
        request.correlationId,
      ),
    );
  }

  @Post(':id/withdrawal')
  @HttpCode(204)
  withdraw(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: TranslationRequest,
    @Body() dto: WithdrawTranslationDto,
  ): Promise<void> {
    return this.translations.withdraw(
      id,
      request.user,
      dto,
      request.correlationId,
    );
  }

  @Post(':id/publication')
  @HttpCode(200)
  @ApiHeader({ name: 'If-Match', required: true })
  @ApiOkResponse({ type: TranslationProposalDetailDto })
  async publish(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: TranslationRequest,
    @Headers('if-match') tag: string | undefined,
    @Body() dto: PublishTranslationDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const version = PublishingService.versionFromEtag(
      id,
      tag,
      proposalResource,
    );
    return withProposalEtag(
      response,
      await this.translations.publish(
        id,
        request.user,
        version,
        dto,
        request.correlationId,
      ),
    );
  }
}

@ApiTags('Translations')
@Controller({ path: 'materials', version: '1' })
export class PublicTranslationsController {
  constructor(private readonly translations: TranslationService) {}

  @Get(':slug/translations')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: PublishedTranslationLanguagesDto })
  async languages(
    @Param('slug') slug: string,
  ): Promise<PublishedTranslationLanguagesDto> {
    return { locales: await this.translations.publicLanguages(slug) };
  }

  @Get(':slug/translations/:locale')
  @Header('Cache-Control', 'no-store')
  @ApiParam({ name: 'locale', enum: STORY_LOCALE_CODES })
  @ApiOkResponse({ type: PublicTranslationDto })
  get(
    @Param('slug') slug: string,
    @Param('locale') code: string,
  ): Promise<PublicTranslationDto> {
    const normalized = normalizeLocaleCode(code, STORY_LOCALE_CODES);
    const locale = STORY_LOCALE_CODES.find((item) => item === normalized);
    if (!locale) throw new NotFoundException({ code: 'translation_not_found' });
    return this.translations.publicTranslation(slug, locale);
  }
}
