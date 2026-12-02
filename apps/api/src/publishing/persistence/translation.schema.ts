import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { uuidv7 } from 'uuidv7';
import {
  STORY_LOCALE_CODES,
  type StoryLocaleCode,
} from '../../locales/locale-registry';
import type { MaterialBlock } from './material.schema';

export enum TranslationProposalStatus {
  Draft = 'Draft',
  Submitted = 'Submitted',
  Published = 'Published',
}

export interface TranslationContent {
  title: string;
  summary?: string;
  body?: string;
  blocks?: MaterialBlock[];
}

@Schema({ collection: 'materialTranslations', timestamps: true })
export class MaterialTranslation {
  @Prop({ type: String, default: uuidv7 })
  _id: string;

  @Prop({ type: Number, default: 1, required: true })
  schemaVersion: number;

  @Prop({ required: true })
  materialId: string;

  @Prop({ type: String, enum: STORY_LOCALE_CODES, required: true })
  locale: StoryLocaleCode;

  @Prop({ type: Number, default: 0, required: true })
  publicationVersion: number;

  @Prop()
  publishedRevisionId?: string;
}

export const MaterialTranslationSchema =
  SchemaFactory.createForClass(MaterialTranslation);
MaterialTranslationSchema.index({ materialId: 1, locale: 1 }, { unique: true });

@Schema({ collection: 'translationProposals', timestamps: true })
export class TranslationProposal {
  @Prop({ type: String, default: uuidv7 })
  _id: string;

  @Prop({ type: Number, default: 1, required: true })
  schemaVersion: number;

  @Prop({ required: true })
  translationId: string;

  @Prop({ required: true })
  contributorId: string;

  @Prop({
    type: String,
    enum: TranslationProposalStatus,
    default: TranslationProposalStatus.Draft,
    required: true,
  })
  status: TranslationProposalStatus;

  @Prop({ type: Number, default: 1, required: true })
  version: number;

  @Prop({ required: true })
  latestRevisionId: string;

  updatedAt: Date;
}

export const TranslationProposalSchema =
  SchemaFactory.createForClass(TranslationProposal);
TranslationProposalSchema.index(
  { translationId: 1, contributorId: 1 },
  { unique: true },
);

@Schema({
  collection: 'translationRevisions',
  timestamps: { updatedAt: false },
})
export class TranslationRevision {
  @Prop({ type: String, default: uuidv7 })
  _id: string;

  @Prop({ type: Number, default: 1, required: true })
  schemaVersion: number;

  @Prop({ required: true })
  proposalId: string;

  @Prop({ required: true })
  translationId: string;

  @Prop({ required: true })
  contributorId: string;

  @Prop({ required: true })
  revisionNumber: number;

  @Prop({ required: true })
  sourceRevisionNumber: number;

  @Prop({ type: Object, required: true })
  content: TranslationContent;
}

export const TranslationRevisionSchema =
  SchemaFactory.createForClass(TranslationRevision);
TranslationRevisionSchema.index(
  { proposalId: 1, revisionNumber: 1 },
  { unique: true },
);
