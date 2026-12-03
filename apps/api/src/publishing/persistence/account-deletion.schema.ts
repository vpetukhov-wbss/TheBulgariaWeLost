import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

@Schema({ collection: 'accountDeletions', timestamps: false })
export class AccountDeletion {
  // Retained for reconciliation with restored snapshots. Never included in the response.
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ required: true })
  reference: string;

  @Prop({ required: true })
  completedAt: Date;

  @Prop({ required: true })
  filesPending: boolean;
}

export const AccountDeletionSchema =
  SchemaFactory.createForClass(AccountDeletion);
