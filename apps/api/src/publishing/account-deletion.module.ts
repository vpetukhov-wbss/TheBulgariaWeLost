import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { Account, AccountSchema } from '../auth/persistence/account.schema';
import { Session, SessionSchema } from '../auth/persistence/session.schema';
import {
  AdministratorAccess,
  AdministratorAccessSchema,
} from '../back-office/persistence/administrator-access.schema';
import {
  MediaQuota,
  MediaQuotaSchema,
} from '../media/persistence/media-quota.schema';
import {
  MediaUpload,
  MediaUploadSchema,
} from '../media/persistence/media-upload.schema';
import { AccountDeletionService } from './account-deletion.service';
import {
  AccountDeletion,
  AccountDeletionSchema,
} from './persistence/account-deletion.schema';
import {
  Material,
  MaterialRevision,
  MaterialRevisionSchema,
  MaterialSchema,
} from './persistence/material.schema';
import {
  PublishingOutboxEvent,
  PublishingOutboxEventSchema,
} from './persistence/publishing-event.schema';
import {
  SavedMaterial,
  SavedMaterialSchema,
} from './persistence/saved-material.schema';
import {
  MaterialTranslation,
  MaterialTranslationSchema,
  TranslationProposal,
  TranslationProposalSchema,
  TranslationRevision,
  TranslationRevisionSchema,
} from './persistence/translation.schema';

@Module({
  imports: [
    ConfigModule,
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
      { name: MediaUpload.name, schema: MediaUploadSchema },
      { name: MediaQuota.name, schema: MediaQuotaSchema },
      { name: PublishingOutboxEvent.name, schema: PublishingOutboxEventSchema },
    ]),
  ],
  providers: [AccountDeletionService],
  exports: [AccountDeletionService, MongooseModule],
})
export class AccountDeletionModule {}
