import { Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, type ClientSession } from 'mongoose';
import { availableAccount } from './account-access';
import { Account } from './persistence/account.schema';

export const anonymousAccountId = '00000000-0000-0000-0000-000000000000';

@Injectable()
export class AccountWriteService {
  constructor(
    @InjectModel(Account.name) private readonly accounts: Model<Account>,
  ) {}

  async requireActive(
    id: string,
    session: ClientSession,
    authVersion?: number,
  ): Promise<void> {
    // Creating account-owned data must serialize with deleting the account.
    const result = await this.accounts
      .updateOne(
        {
          _id: id,
          ...availableAccount(),
          ...(authVersion === undefined ? {} : { authVersion }),
        },
        { $inc: { ownedDataVersion: 1 } },
        { session, timestamps: false },
      )
      .exec();
    if (!result.matchedCount) throw new UnauthorizedException();
  }
}
