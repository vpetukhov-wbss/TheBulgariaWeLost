import {
  Body,
  Controller,
  Header,
  HttpCode,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { SignedInAccount } from '../auth/strategies/jwt.strategy';
import type { RequestWithUser } from '../utils/types/request-with-user.type';
import { AccountDeletionService } from './account-deletion.service';
import {
  AccountDeletionReceiptDto,
  DeleteAccountDto,
} from './dto/delete-account.dto';

@ApiTags('Auth')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), ThrottlerGuard)
@Controller({ path: 'auth/me/account-deletion', version: '1' })
export class AccountDeletionController {
  constructor(private readonly deletion: AccountDeletionService) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { ttl: 60_000, limit: 6 } })
  @ApiOkResponse({ type: AccountDeletionReceiptDto })
  remove(
    @Request() request: RequestWithUser<SignedInAccount>,
    @Body() dto: DeleteAccountDto,
  ) {
    return this.deletion.remove(request.user, dto.password);
  }
}
