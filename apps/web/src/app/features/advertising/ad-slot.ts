import { TranslatePipe } from '../../core/localization/translate.pipe';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import type { ElementRef } from '@angular/core';
import { rxResource, takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, map, of, switchMap } from 'rxjs';
import type { Placement } from '../../api/generated/models/placement';
import type { PublicAd } from '../../api/generated/models/public-ad';
import { AdvertisingService } from '../../api/generated/services/advertising.service';
import { MediaService } from '../../api/generated/services/media.service';

@Component({
  imports: [TranslatePipe],
  selector: 'app-ad-slot',
  template: `
    @if (display(); as item) {
      <aside #banner [attr.aria-label]="'Реклама' | t">
        <span>{{ 'Реклама' | t }}</span>
        <a
          [href]="item.ad.destinationUrl"
          rel="sponsored noopener noreferrer"
          target="_blank"
          (click)="record(item.ad, 'Click')"
          (auxclick)="recordMiddle($event, item.ad)"
        >
          <img [src]="item.objectUrl" alt="" />
          {{ item.ad.text }} <span class="sr-only">{{ '(отваря нов раздел)' | t }}</span>
        </a>
      </aside>
    }
  `,
  styles: `
    aside {
      margin-block: 1rem;
      padding: 0.85rem;
      border: 1px solid var(--border-basic-color-4);
      border-radius: 0.5rem;
      overflow-wrap: anywhere;
    }
    aside > span {
      font-size: 0.85rem;
      font-weight: 600;
    }
    a {
      display: grid;
      justify-items: start;
      gap: 0.35rem;
    }
    img {
      display: block;
      max-width: 100%;
      max-height: 12rem;
      object-fit: contain;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdSlot {
  readonly placement = input.required<Placement>();
  readonly contextId = input<string>();
  private readonly api = inject(AdvertisingService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly media = inject(MediaService);
  private readonly banner = viewChild<ElementRef<HTMLElement>>('banner');
  private readonly delivery = rxResource({
    params: () => ({ placement: this.placement(), contextId: this.contextId() }),
    stream: ({ params }) =>
      this.api.getAd(params).pipe(
        switchMap(({ ad }) =>
          ad
            ? this.media
                .readMedia({ assetId: ad.mediaAssetId, variant: 'preview', grant: ad.grant })
                .pipe(map((blob) => ({ ad, blob })))
            : of(undefined),
        ),
        catchError(() => of(undefined)),
      ),
  });
  protected readonly display = signal<{ ad: PublicAd; objectUrl: string } | undefined>(undefined);

  constructor() {
    effect((cleanup) => {
      const result = this.delivery.hasValue() ? this.delivery.value() : undefined;
      if (!result) {
        this.display.set(undefined);
        return;
      }
      const objectUrl = URL.createObjectURL(result.blob);
      this.display.set({ ad: result.ad, objectUrl });
      cleanup(() => URL.revokeObjectURL(objectUrl));
    });
    effect((cleanup) => {
      const banner = this.banner();
      const display = this.display();
      if (!display || !banner || typeof IntersectionObserver !== 'function') return;
      const observer = new IntersectionObserver(
        ([entry]) => {
          if (!entry?.isIntersecting || entry.intersectionRatio < 0.5) return;
          observer.disconnect();
          this.record(display.ad, 'Impression');
        },
        { threshold: 0.5 },
      );
      observer.observe(banner.nativeElement);
      cleanup(() => observer.disconnect());
    });
  }

  protected record(ad: PublicAd, event: 'Click' | 'Impression'): void {
    this.api
      .recordAdInteraction({ body: { event, grant: ad.grant } })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ error: () => undefined });
  }

  protected recordMiddle(event: MouseEvent, ad: PublicAd): void {
    if (event.button === 1) this.record(ad, 'Click');
  }
}
