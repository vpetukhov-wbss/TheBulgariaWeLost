import { ApiProperty } from '@nestjs/swagger';
import { IsByteLength, IsString } from 'class-validator';

export class DeleteAccountDto {
  @ApiProperty({ minLength: 1, maxLength: 72 })
  @IsString()
  @IsByteLength(1, 72)
  password: string;
}

export class AccountDeletionReceiptDto {
  @ApiProperty({ format: 'uuid' })
  reference: string;

  @ApiProperty()
  filesPending: boolean;
}
