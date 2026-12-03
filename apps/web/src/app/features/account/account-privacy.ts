import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { NbAlertModule, NbButtonModule, NbCardModule } from '@nebular/theme';
import { AuthService } from '../../api/generated/services/auth.service';
import { SiteNumberPipe } from '../../core/localization/site-formats.pipe';
import { TranslatePipe } from '../../core/localization/translate.pipe';

@Component({
  imports: [RouterLink, NbAlertModule, NbButtonModule, NbCardModule, SiteNumberPipe, TranslatePipe],
  templateUrl: './account-privacy.html',
  styleUrl: './account.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AccountPrivacy {
  private readonly auth = inject(AuthService);
  protected readonly preview = rxResource({
    stream: () => this.auth.getAccountDeletionPreview(),
  });
}
