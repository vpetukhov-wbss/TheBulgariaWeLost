import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { catchError, of, switchMap } from 'rxjs';
import type { ArchiveImage } from '../../api/generated/models/archive-image';
import { MediaService } from '../../api/generated/services/media.service';

@Component({
  selector: 'app-archive-image-preview',
  template: `
    @if (objectUrl(); as url) {
      <img
        #imageElement
        [src]="url"
        [alt]="decorative() ? '' : image().alternativeText"
        [class.portrait]="portrait()"
        (load)="onLoad(imageElement)"
        decoding="async"
      />
    }
  `,
  styles: `
    :host {
      display: block;
      height: var(--archive-preview-height, 220px);
      background: var(--archive-image);
    }

    img {
      display: block;
      width: 100%;
      height: 100%;
      object-fit: var(--archive-preview-fit, cover);
      object-position: center;
    }

    img.portrait {
      object-fit: contain;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ArchiveImagePreview {
  readonly slug = input.required<string>();
  readonly image = input.required<ArchiveImage>();
  readonly decorative = input(false);
  readonly priority = input(false);

  private readonly media = inject(MediaService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly visible = signal(false);
  private readonly preview = rxResource({
    params: () =>
      this.priority() || this.visible()
        ? { slug: this.slug(), assetId: this.image().assetId }
        : undefined,
    stream: ({ params }) =>
      this.media.getArchiveImagePreviewGrant(params).pipe(
        switchMap(({ grant }) =>
          this.media.readMedia({ assetId: params.assetId, variant: 'preview', grant }),
        ),
        catchError(() => of(undefined)),
      ),
  });
  protected readonly portrait = signal(false);
  protected readonly objectUrl = signal<string | undefined>(undefined);

  constructor() {
    if (typeof IntersectionObserver !== 'function') {
      this.visible.set(true);
    } else {
      effect((cleanup) => {
        if (this.priority()) return;
        const observer = new IntersectionObserver(
          ([entry]) => {
            if (!entry?.isIntersecting) return;
            observer.disconnect();
            this.visible.set(true);
          },
          { rootMargin: '200px' },
        );
        observer.observe(this.host);
        cleanup(() => observer.disconnect());
      });
    }
    effect((cleanup) => {
      const blob = this.preview.hasValue() ? this.preview.value() : undefined;
      const url = blob ? URL.createObjectURL(blob) : undefined;
      this.objectUrl.set(url);
      if (url) cleanup(() => URL.revokeObjectURL(url));
    });
  }
  protected onLoad(image: HTMLImageElement): void {
    this.portrait.set(image.naturalHeight > image.naturalWidth);
  }
}
