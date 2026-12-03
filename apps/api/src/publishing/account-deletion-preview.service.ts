import { Injectable } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { Material } from './persistence/material.schema';
import {
  MaterialTranslation,
  TranslationProposal,
  TranslationRevision,
} from './persistence/translation.schema';

export class AccountDeletionPreviewDto {
  @ApiProperty({ type: 'integer', minimum: 0 })
  retainedMaterials: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  materialDrafts: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  retainedTranslations: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  translationDrafts: number;
}

@Injectable()
export class AccountDeletionPreviewService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Material.name) private readonly materials: Model<Material>,
    @InjectModel(MaterialTranslation.name)
    private readonly translations: Model<MaterialTranslation>,
    @InjectModel(TranslationProposal.name)
    private readonly proposals: Model<TranslationProposal>,
    @InjectModel(TranslationRevision.name)
    private readonly revisions: Model<TranslationRevision>,
  ) {}

  preview(accountId: string): Promise<AccountDeletionPreviewDto> {
    return this.connection.transaction(
      async (session) => {
        const [materials] = await this.materials
          .aggregate<
            Pick<
              AccountDeletionPreviewDto,
              'retainedMaterials' | 'materialDrafts'
            >
          >([
            { $match: { authorId: accountId } },
            {
              $group: {
                _id: null,
                retainedMaterials: {
                  $sum: {
                    $cond: [{ $gt: ['$publishedRevisionNumber', 0] }, 1, 0],
                  },
                },
                materialDrafts: {
                  $sum: {
                    $cond: [
                      {
                        $or: [
                          { $not: [{ $gt: ['$publishedRevisionNumber', 0] }] },
                          { $gt: ['$workingRevisionNumber', 0] },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
              },
            },
          ])
          .session(session)
          .exec();

        const [translations] = await this.proposals
          .aggregate<
            Pick<
              AccountDeletionPreviewDto,
              'retainedTranslations' | 'translationDrafts'
            >
          >([
            { $match: { contributorId: accountId } },
            {
              $lookup: {
                from: this.translations.collection.name,
                localField: 'translationId',
                foreignField: '_id',
                as: 'slot',
              },
            },
            { $unwind: '$slot' },
            {
              $lookup: {
                from: this.revisions.collection.name,
                localField: 'slot.publishedRevisionId',
                foreignField: '_id',
                as: 'published',
              },
            },
            {
              $group: {
                _id: null,
                retainedTranslations: {
                  $sum: {
                    $cond: [{ $in: ['$_id', '$published.proposalId'] }, 1, 0],
                  },
                },
                translationDrafts: {
                  $sum: {
                    $cond: [
                      {
                        $in: [
                          '$status',
                          ['Draft', 'Submitted', 'ChangesRequested'],
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
              },
            },
          ])
          .session(session)
          .exec();

        return {
          retainedMaterials: materials?.retainedMaterials ?? 0,
          materialDrafts: materials?.materialDrafts ?? 0,
          retainedTranslations: translations?.retainedTranslations ?? 0,
          translationDrafts: translations?.translationDrafts ?? 0,
        };
      },
      { readConcern: { level: 'snapshot' } },
    );
  }
}
