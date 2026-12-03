import {
  Body,
  Controller,
  Get,
  Headers,
  Header,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AllConfigType } from '../config/config.type';
import { archiveSiteName, materialShareHtml } from './material-share';
import {
  STORY_LOCALE_CODES,
  normalizeLocaleCode,
} from '../locales/locale-registry';
import { TranslationService } from './translation.service';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiExcludeEndpoint,
  ApiHeader,
  ApiOkResponse,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { SignedInAccount } from '../auth/strategies/jwt.strategy';
import { BackOfficeGuard } from '../back-office/back-office.guard';
import type { RequestWithUser } from '../utils/types/request-with-user.type';
import {
  CreateMaterialDto,
  MaterialDetailDto,
  MaterialPageDto,
  MaterialRevisionDetailDto,
  MaterialRevisionPageDto,
  PublicMaterialDto,
  RestoreMaterialRevisionDto,
  TransitionMaterialDto,
  UpdateMaterialDraftDto,
} from './dto/material.dto';
import {
  MaterialStatus,
  MaterialType,
  WorkingStatus,
} from './persistence/material.schema';
import { PublishingService } from './publishing.service';

@ApiTags('Publishing')
@ApiBearerAuth()
@Controller({ path: 'admin/v1/materials', version: VERSION_NEUTRAL })
@UseGuards(AuthGuard('jwt'), BackOfficeGuard)
export class PublishingController {
  constructor(private readonly publishing: PublishingService) {}

  @Get()
  @ApiOkResponse({ type: MaterialPageDto })
  @ApiQuery({ name: 'status', enum: MaterialStatus, required: false })
  @ApiQuery({ name: 'workingStatus', enum: WorkingStatus, required: false })
  @ApiQuery({ name: 'type', enum: MaterialType, required: false })
  list(
    @Req() request: RequestWithUser<SignedInAccount>,
    @Query('status', new ParseEnumPipe(MaterialStatus, { optional: true }))
    status?: MaterialStatus,
    @Query(
      'workingStatus',
      new ParseEnumPipe(WorkingStatus, { optional: true }),
    )
    workingStatus?: WorkingStatus,
    @Query('type', new ParseEnumPipe(MaterialType, { optional: true }))
    type?: MaterialType,
  ): Promise<MaterialPageDto> {
    return this.publishing.list(request.user, false, {
      status,
      workingStatus,
      type,
    });
  }

  @Post()
  @ApiCreatedResponse({ type: MaterialDetailDto })
  async create(
    @Req() request: RequestWithUser<SignedInAccount>,
    @Body() dto: CreateMaterialDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MaterialDetailDto> {
    const material = await this.publishing.create(
      request.user,
      dto,
      request.correlationId,
    );
    response.location(`/api/admin/v1/materials/${material.id}`);
    response.setHeader('ETag', PublishingService.etag(material));
    return material;
  }

  @Get(':id')
  @ApiOkResponse({ type: MaterialDetailDto })
  async get(
    @Req() request: RequestWithUser<SignedInAccount>,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MaterialDetailDto> {
    const material = await this.publishing.get(request.user, id);
    response.setHeader('ETag', PublishingService.etag(material));
    return material;
  }

  @Patch(':id')
  @ApiHeader({ name: 'If-Match', required: true })
  @ApiOkResponse({ type: MaterialDetailDto })
  async update(
    @Req() request: RequestWithUser<SignedInAccount>,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() dto: UpdateMaterialDraftDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MaterialDetailDto> {
    const material = await this.publishing.updateDraft(
      request.user,
      id,
      PublishingService.versionFromEtag(id, ifMatch),
      dto,
      request.correlationId,
    );
    response.setHeader('ETag', PublishingService.etag(material));
    return material;
  }

  @Post(':id/transitions')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: MaterialDetailDto })
  async transition(
    @Req() request: RequestWithUser<SignedInAccount>,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TransitionMaterialDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MaterialDetailDto> {
    const material = await this.publishing.transition(
      request.user,
      id,
      dto,
      request.correlationId,
    );
    response.setHeader('ETag', PublishingService.etag(material));
    return material;
  }

  @Get(':id/revisions')
  @ApiOkResponse({ type: MaterialRevisionPageDto })
  revisions(
    @Req() request: RequestWithUser<SignedInAccount>,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<MaterialRevisionPageDto> {
    return this.publishing.revisionsFor(request.user, id);
  }

  @Get(':id/revisions/:number')
  @ApiOkResponse({ type: MaterialRevisionDetailDto })
  revision(
    @Req() request: RequestWithUser<SignedInAccount>,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('number', ParseIntPipe) number: number,
  ): Promise<MaterialRevisionDetailDto> {
    return this.publishing.revision(request.user, id, number);
  }

  @Post(':id/revision-restorations')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: MaterialDetailDto })
  async restoreRevision(
    @Req() request: RequestWithUser<SignedInAccount>,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RestoreMaterialRevisionDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MaterialDetailDto> {
    const material = await this.publishing.restoreRevision(
      request.user,
      id,
      dto,
      request.correlationId,
    );
    response.setHeader('ETag', PublishingService.etag(material));
    return material;
  }
}

@ApiTags('Publishing')
@Controller({ path: 'materials', version: '1' })
export class PublicPublishingController {
  constructor(
    private readonly publishing: PublishingService,
    private readonly config: ConfigService<AllConfigType>,
    private readonly translations: TranslationService,
  ) {}

  @Get([':slug/share-head', ':slug/:locale/share-head'])
  @ApiExcludeEndpoint()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async shareHead(
    @Param('slug') slug: string,
    @Param('locale') code?: string,
  ): Promise<string> {
    const unavailable = `<title>${archiveSiteName}</title><meta name="robots" content="noindex,follow">`;
    try {
      const material = await this.publishing.publicBySlug(slug);
      if (!material.content.rights.publicDisplayAllowed) return unavailable;
      const normalized = normalizeLocaleCode(code, STORY_LOCALE_CODES);
      const editions = (
        await this.translations.archiveEditions(material.id)
      ).flatMap(({ slot, revision }) =>
        revision ? [{ locale: slot.locale, content: revision.content }] : [],
      );
      const translation = editions.find(({ locale }) => locale === normalized);
      if (code && !translation) return unavailable;
      return materialShareHtml(
        material,
        this.config.getOrThrow('app.frontendDomain', { infer: true }),
        editions.map(({ locale }) => locale),
        translation,
      );
    } catch (error: unknown) {
      if (!(error instanceof NotFoundException)) throw error;
      return unavailable;
    }
  }

  @Get(':slug')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: PublicMaterialDto })
  publicMaterial(@Param('slug') slug: string): Promise<PublicMaterialDto> {
    return this.publishing.publicBySlug(slug);
  }
}
