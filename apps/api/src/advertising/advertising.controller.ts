import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { SignedInAccount } from '../auth/strategies/jwt.strategy';
import { AdministratorGuard } from '../back-office/administrator.guard';
import { BackOfficeGuard } from '../back-office/back-office.guard';
import type { RequestWithUser } from '../utils/types/request-with-user.type';
import {
  AdDailyMetric,
  AdInteraction,
  Advertiser,
  AdvertiserInput,
  AdvertiserUpdate,
  Campaign,
  CampaignInput,
  CampaignTransition,
  CampaignUpdate,
  MetricRange,
  PlacementContext,
  AdPlacementResult,
} from './advertising.dto';
import { AdvertisingService } from './advertising.service';

type AdminRequest = RequestWithUser<SignedInAccount>;
const idPipe = new ParseUUIDPipe({ version: '7' });

@ApiTags('Admin advertising')
@ApiBearerAuth()
@Controller({ path: 'admin/v1', version: VERSION_NEUTRAL })
@UseGuards(AuthGuard('jwt'), BackOfficeGuard, AdministratorGuard)
export class AdminAdvertisingController {
  constructor(private readonly advertising: AdvertisingService) {}

  @Get('advertisers')
  @ApiOkResponse({ type: [Advertiser] })
  listAdvertisers() {
    return this.advertising.listAdvertisers();
  }

  @Post('advertisers')
  @ApiCreatedResponse({ type: Advertiser })
  createAdvertiser(@Body() input: AdvertiserInput, @Req() actor: AdminRequest) {
    return this.advertising.createAdvertiser(input, actor);
  }

  @Get('advertisers/:id')
  @ApiOkResponse({ type: Advertiser })
  getAdvertiser(@Param('id', idPipe) id: string) {
    return this.advertising.advertiser(id);
  }

  @Patch('advertisers/:id')
  @ApiOkResponse({ type: Advertiser })
  updateAdvertiser(
    @Param('id', idPipe) id: string,
    @Body() input: AdvertiserUpdate,
    @Req() actor: AdminRequest,
  ) {
    return this.advertising.updateAdvertiser(id, input, actor);
  }

  @Get('ad-campaigns')
  @ApiOkResponse({ type: [Campaign] })
  listCampaigns() {
    return this.advertising.listCampaigns();
  }

  @Post('ad-campaigns')
  @ApiCreatedResponse({ type: Campaign })
  createCampaign(@Body() input: CampaignInput, @Req() actor: AdminRequest) {
    return this.advertising.createCampaign(input, actor);
  }

  @Get('ad-campaigns/:id')
  @ApiOkResponse({ type: Campaign })
  getCampaign(@Param('id', idPipe) id: string) {
    return this.advertising.campaign(id);
  }

  @Patch('ad-campaigns/:id')
  @ApiOkResponse({ type: Campaign })
  updateCampaign(
    @Param('id', idPipe) id: string,
    @Body() input: CampaignUpdate,
    @Req() actor: AdminRequest,
  ) {
    return this.advertising.updateCampaign(id, input, actor);
  }

  @Post('ad-campaigns/:id/transitions')
  @HttpCode(200)
  @ApiOkResponse({ type: Campaign })
  transitionCampaign(
    @Param('id', idPipe) id: string,
    @Body() input: CampaignTransition,
    @Req() actor: AdminRequest,
  ) {
    return this.advertising.transition(id, input, actor);
  }

  @Get('ad-campaigns/:id/metrics')
  @ApiOkResponse({ type: [AdDailyMetric] })
  listCampaignMetrics(
    @Param('id', idPipe) id: string,
    @Query() range: MetricRange,
  ) {
    return this.advertising.metrics(id, range);
  }
}

@ApiTags('Advertising')
@Controller({ path: 'ads', version: '1' })
@UseGuards(ThrottlerGuard)
export class PublicAdvertisingController {
  constructor(private readonly advertising: AdvertisingService) {}

  @Get('placement')
  @ApiOkResponse({ type: AdPlacementResult })
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  async getAd(@Query() context: PlacementContext): Promise<AdPlacementResult> {
    const ad = await this.advertising.select(context);
    return ad ? { ad } : {};
  }

  @Post('interactions')
  @HttpCode(204)
  @ApiNoContentResponse()
  @Throttle({ default: { ttl: 60_000, limit: 120 } })
  recordAdInteraction(@Body() input: AdInteraction) {
    return this.advertising.count(input);
  }
}
