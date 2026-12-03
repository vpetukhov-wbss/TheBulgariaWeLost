import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { TranslationContent } from '../../api/generated/models/translation-content';
import { storyDirection } from './story-languages';

@Component({
  selector: 'app-translation-text',
  template: `
    <div [attr.lang]="language()" [attr.dir]="direction()">
      @if (showTitle()) {
        <h2>{{ content().title }}</h2>
      }
      @if (content().summary; as summary) {
        <p class="summary">{{ summary }}</p>
      }
      @if (content().body; as body) {
        <p>{{ body }}</p>
      }
      @for (block of content().blocks ?? []; track block.id) {
        @switch (block.type) {
          @case ('Heading') {
            @if (showTitle()) {
              <h3>{{ block.text }}</h3>
            } @else {
              <h2 class="block-heading">{{ block.text }}</h2>
            }
          }
          @case ('Quote') {
            <blockquote>{{ block.text }}</blockquote>
          }
          @case ('Paragraph') {
            <p>{{ block.text }}</p>
          }
        }
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    div {
      text-align: start;
    }
    h2 {
      font-size: 1.125rem;
      line-height: 1.45;
    }
    h3,
    .block-heading {
      font-size: 1.0625rem;
    }
    p,
    blockquote {
      white-space: pre-wrap;
      line-height: 1.65;
    }
    .summary {
      font-weight: 600;
    }
    blockquote {
      margin-inline: 0;
      border-inline-start: 0.2rem solid var(--color-primary-500);
      padding-inline-start: 1rem;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TranslationText {
  readonly content = input.required<TranslationContent>();
  readonly language = input.required<string>();
  readonly showTitle = input(true);
  protected readonly direction = computed(() => storyDirection(this.language()));
}
