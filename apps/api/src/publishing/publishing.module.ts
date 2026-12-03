import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Session, SessionSchema } from '../auth/persistence/session.schema';
import {
  AdministratorAccess,
  AdministratorAccessSchema,
} from '../back-office/persistence/administrator-access.schema';
import { AccountDeletionController } from './account-deletion.controller';
import { AccountDeletionService } from './account-deletion.service';
import {
  AccountDeletion,
  AccountDeletionSchema,
} from './persistence/account-deletion.schema';
import { AccountDeletionPreviewController } from './account-deletion-preview.controller';
import { AccountDeletionPreviewService } from './account-deletion-preview.service';
import {
  MediaQuota,
  MediaQuotaSchema,
} from '../media/persistence/media-quota.schema';
import { AuthModule } from '../auth/auth.module';
import { Account, AccountSchema } from '../auth/persistence/account.schema';
import { BackOfficeGuard } from '../back-office/back-office.guard';
import { CatalogModule } from '../catalog/catalog.module';
import {
  AuthorController,
  SavedMaterialsController,
} from './author.controller';
import {
  MediaUpload,
  MediaUploadSchema,
} from '../media/persistence/media-upload.schema';
import {
  Material,
  MaterialRevision,
  MaterialRevisionSchema,
  MaterialSchema,
} from './persistence/material.schema';
import {
  PublishingAuditEvent,
  PublishingAuditEventSchema,
  PublishingOutboxEvent,
  PublishingOutboxEventSchema,
} from './persistence/publishing-event.schema';
import {
  PublicPublishingController,
  PublishingController,
} from './publishing.controller';
import { PublishingService } from './publishing.service';
import {
  SavedMaterial,
  SavedMaterialSchema,
} from './persistence/saved-material.schema';
import { SavedMaterialsService } from './saved-materials.service';
import {
  MaterialTranslation,
  MaterialTranslationSchema,
  TranslationProposal,
  TranslationProposalSchema,
  TranslationRevision,
  TranslationRevisionSchema,
} from './persistence/translation.schema';
import {
  ContributorTranslationsController,
  EditorialTranslationsController,
  PublicTranslationsController,
} from './translation.controller';
import { TranslationService } from './translation.service';

@Module({
  imports: [
    AuthModule,
    CatalogModule,
    MongooseModule.forFeature([
      { name: Account.name, schema: AccountSchema },
      { name: Session.name, schema: SessionSchema },
      { name: AdministratorAccess.name, schema: AdministratorAccessSchema },
      { name: AccountDeletion.name, schema: AccountDeletionSchema },
      { name: Material.name, schema: MaterialSchema },
      { name: MaterialRevision.name, schema: MaterialRevisionSchema },
      { name: MaterialTranslation.name, schema: MaterialTranslationSchema },
      { name: TranslationProposal.name, schema: TranslationProposalSchema },
      { name: TranslationRevision.name, schema: TranslationRevisionSchema },
      { name: SavedMaterial.name, schema: SavedMaterialSchema },
      { name: PublishingAuditEvent.name, schema: PublishingAuditEventSchema },
      {
        name: PublishingOutboxEvent.name,
        schema: PublishingOutboxEventSchema,
      },
      { name: MediaUpload.name, schema: MediaUploadSchema },
      { name: MediaQuota.name, schema: MediaQuotaSchema },
    ]),
  ],
  controllers: [
    AccountDeletionController,
    AccountDeletionPreviewController,
    PublishingController,
    PublicPublishingController,
    AuthorController,
    SavedMaterialsController,
    ContributorTranslationsController,
    EditorialTranslationsController,
    PublicTranslationsController,
  ],
  providers: [
    AccountDeletionService,
    AccountDeletionPreviewService,
    PublishingService,
    BackOfficeGuard,
    SavedMaterialsService,
    TranslationService,
  ],
  exports: [PublishingService],
})
export class PublishingModule {}
