import {
  Body,
  ConflictException,
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UseGuards,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { InjectModel } from '@nestjs/mongoose';
import { IsUUID } from 'class-validator';
import type { Response } from 'express';
import { Model } from 'mongoose';
import { uuidv7 } from 'uuidv7';
import { ObjectReferenceDto } from './dto/media-upload.dto';
import { MediaServiceGuard } from './media-service.guard';
import {
  MediaAccessStatus,
  MediaUpload,
} from './persistence/media-upload.schema';

class MediaErasureLeaseDto {
  @ApiProperty({ format: 'uuid' })
  assetId: string;

  @ApiProperty({ format: 'uuid' })
  attemptId: string;

  @ApiProperty({ type: [ObjectReferenceDto] })
  objects: ObjectReferenceDto[];
}

class CompleteErasureDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('7')
  attemptId: string;
}

@ApiTags('Internal media')
@ApiBearerAuth('serviceToken')
@UseGuards(MediaServiceGuard)
@Controller({ path: 'internal/media/v1/erasures', version: VERSION_NEUTRAL })
export class MediaErasureController {
  constructor(
    @InjectModel(MediaUpload.name) private readonly uploads: Model<MediaUpload>,
  ) {}

  @Post('lease')
  @HttpCode(200)
  @ApiOkResponse({ type: MediaErasureLeaseDto })
  @ApiNoContentResponse()
  async lease(
    @Res({ passthrough: true }) response: Response,
  ): Promise<MediaErasureLeaseDto | undefined> {
    const now = new Date();
    const attemptId = uuidv7();
    const asset = await this.uploads
      .findOneAndUpdate(
        {
          accessStatus: MediaAccessStatus.Removed,
          erasureAvailableAt: { $lte: now },
        },
        {
          $set: {
            erasureAttemptId: attemptId,
            erasureAvailableAt: new Date(now.getTime() + 90_000),
          },
        },
        { new: true, sort: { erasureAvailableAt: 1, _id: 1 } },
      )
      .exec();
    if (!asset) {
      response.status(204);
      return;
    }
    const original = {
      storageLocationId: asset.storageLocationId,
      fileKey: asset.fileKey,
    };
    const objects = [original];
    if (asset.previewFileKey && asset.previewStorageLocationId) {
      objects.push({
        storageLocationId: asset.previewStorageLocationId,
        fileKey: asset.previewFileKey,
      });
    }
    if (
      asset.inspectionPreviewFileKey &&
      !objects.some(
        ({ storageLocationId, fileKey }) =>
          storageLocationId === asset.storageLocationId &&
          fileKey === asset.inspectionPreviewFileKey,
      )
    ) {
      objects.push({
        storageLocationId: asset.storageLocationId,
        fileKey: asset.inspectionPreviewFileKey,
      });
    }
    return { assetId: asset._id, attemptId, objects };
  }

  @Post(':id/complete')
  @HttpCode(204)
  @ApiNoContentResponse()
  async complete(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CompleteErasureDto,
  ): Promise<void> {
    const result = await this.uploads
      .deleteOne({
        _id: id,
        accessStatus: MediaAccessStatus.Removed,
        erasureAttemptId: dto.attemptId,
        erasureAvailableAt: { $gt: new Date() },
      })
      .exec();
    if (!result.deletedCount && (await this.uploads.exists({ _id: id })))
      throw new ConflictException({ code: 'media_erasure_lease_expired' });
  }
}
