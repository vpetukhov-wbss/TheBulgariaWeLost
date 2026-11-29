import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { AdministratorGuard } from '../back-office/administrator.guard';
import { BackOfficeGuard } from '../back-office/back-office.guard';
import { CatalogModule } from '../catalog/catalog.module';
import {
  MediaUpload,
  MediaUploadSchema,
} from '../media/persistence/media-upload.schema';
import {
  PublishingAuditEvent,
  PublishingAuditEventSchema,
} from '../publishing/persistence/publishing-event.schema';
import { PublishingModule } from '../publishing/publishing.module';
import {
  AdminAdvertisingController,
  PublicAdvertisingController,
} from './advertising.controller';
import {
  AdvertiserRecord,
  AdvertiserSchema,
  CampaignRecord,
  CampaignSchema,
  InteractionReceipt,
  InteractionReceiptSchema,
  MetricRecord,
  MetricSchema,
} from './advertising.schema';
import { AdvertisingService } from './advertising.service';

@Module({
  imports: [
    AuthModule,
    CatalogModule,
    PublishingModule,
    JwtModule.register({}),
    MongooseModule.forFeature([
      { name: AdvertiserRecord.name, schema: AdvertiserSchema },
      { name: CampaignRecord.name, schema: CampaignSchema },
      { name: MetricRecord.name, schema: MetricSchema },
      { name: InteractionReceipt.name, schema: InteractionReceiptSchema },
      { name: MediaUpload.name, schema: MediaUploadSchema },
      { name: PublishingAuditEvent.name, schema: PublishingAuditEventSchema },
    ]),
  ],
  controllers: [AdminAdvertisingController, PublicAdvertisingController],
  providers: [AdvertisingService, BackOfficeGuard, AdministratorGuard],
  exports: [AdvertisingService],
})
export class AdvertisingModule {}
