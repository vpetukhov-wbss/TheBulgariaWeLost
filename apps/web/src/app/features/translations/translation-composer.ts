import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { NbAlertModule, NbButtonModule, NbCardModule, NbInputModule } from '@nebular/theme';
import type { MaterialBlock } from '../../api/generated/models/material-block';
import type { StoryLocaleCode } from '../../api/generated/models/story-locale-code';
import { TranslatePipe } from '../../core/localization/translate.pipe';
import {
  StoryLanguages,
  storyDirection,
  storyLocale,
  translationStatuses,
} from './story-languages';
import { TranslationComposerStore } from './translation-composer.store';
import { TranslationSelect } from './translation-select';
import { TranslationText } from './translation-text';

@Component({
  imports: [
    RouterLink,
    NbAlertModule,
    NbButtonModule,
    NbCardModule,
    NbInputModule,
    TranslatePipe,
    TranslationSelect,
    TranslationText,
  ],
  providers: [TranslationComposerStore],
  templateUrl: './translation-composer.html',
  styleUrl: './translation-workspace.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TranslationComposer {
  protected readonly store = inject(TranslationComposerStore);
  protected readonly languages = inject(StoryLanguages);
  protected readonly direction = storyDirection;
  protected readonly statuses = translationStatuses;
  protected readonly expanded =
    inject(DOCUMENT).defaultView?.matchMedia('(min-width: 46rem)').matches ?? true;
  protected readonly params = toSignal(inject(ActivatedRoute).paramMap, { requireSync: true });
  protected readonly newLanguage = signal('');
  protected readonly blockTypeCodes = ['Heading', 'Paragraph', 'Quote'] as const;
  protected readonly blockTypes = {
    Heading: 'Заглавие',
    Paragraph: 'Абзац',
    Quote: 'Цитат',
  } as const;
  protected readonly tabs = computed(() =>
    this.languages.catalog().flatMap(({ code, nativeName }) => {
      const saved = this.store.proposals().find((item) => item.locale === code);
      const draft = this.store.drafts()[code];
      if (!saved && !draft) return [];
      return [
        {
          code,
          nativeName,
          status: draft?.proposal?.status ?? saved?.status ?? 'Draft',
          dirty: draft?.dirty ?? false,
        },
      ];
    }),
  );
  protected readonly available = computed(() => {
    const original = this.store.source()?.locale;
    const existing = new Set(this.tabs().map(({ code }) => code));
    return this.languages
      .catalog()
      .filter(({ code }) => code.toLowerCase() !== original?.toLowerCase() && !existing.has(code))
      .map(({ code, nativeName }) => ({ value: code, label: nativeName, lang: code }));
  });

  constructor() {
    effect(() => {
      const id = this.params().get('id') ?? '';
      untracked(() => this.open(id));
    });
  }

  protected open(id = this.params().get('id') ?? ''): void {
    this.newLanguage.set('');
    void this.store.open(id);
  }

  protected addLanguage(): void {
    const locale = storyLocale(this.newLanguage());
    if (!locale) return;
    this.newLanguage.set('');
    void this.store.select(locale);
  }

  protected block(
    code: StoryLocaleCode,
    id: string,
    change: Partial<Pick<MaterialBlock, 'type' | 'text'>>,
  ): void {
    const blocks = this.store.drafts()[code]?.content?.blocks ?? [];
    this.store.edit({
      blocks: blocks.map((block) => (block.id === id ? { ...block, ...change } : block)),
    });
  }

  protected removeBlock(id: string): void {
    const blocks = this.store.current()?.content?.blocks ?? [];
    this.store.edit({ blocks: blocks.filter((block) => block.id !== id) });
  }

  protected addBlock(): void {
    const blocks = this.store.current()?.content?.blocks ?? [];
    if (blocks.length < 40)
      this.store.edit({
        blocks: [...blocks, { id: crypto.randomUUID(), type: 'Paragraph', text: '' }],
      });
  }

  protected blockType(code: StoryLocaleCode, id: string, value: string): void {
    if (value === 'Heading' || value === 'Paragraph' || value === 'Quote')
      this.block(code, id, { type: value });
  }
}
