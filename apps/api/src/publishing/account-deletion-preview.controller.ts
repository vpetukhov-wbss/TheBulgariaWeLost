import { Controller, Get, Header, Request, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { SignedInAccount } from '../auth/strategies/jwt.strategy';
import type { RequestWithUser } from '../utils/types/request-with-user.type';
import {
  AccountDeletionPreviewDto,
  AccountDeletionPreviewService,
} from './account-deletion-preview.service';

@ApiTags('Auth')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'))
@Controller({ path: 'auth/me/account-deletion-preview', version: '1' })
export class AccountDeletionPreviewController {
  constructor(private readonly deletion: AccountDeletionPreviewService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: AccountDeletionPreviewDto })
  preview(
    @Request() request: RequestWithUser<SignedInAccount>,
  ): Promise<AccountDeletionPreviewDto> {
    return this.deletion.preview(request.user.profile.id);
  }
}
