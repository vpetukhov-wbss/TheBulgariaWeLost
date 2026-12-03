import { Injectable, computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { STORY_LOCALE_CODE } from '../../api/generated/models/story-locale-code-array';
import type { StoryLocaleCode } from '../../api/generated/models/story-locale-code';
import { LocalesService } from '../../api/generated/services/locales.service';
import type { TranslationProposalStatus } from '../../api/generated/models/translation-proposal-status';

export const openPreferredStoryLanguage = { preferStoryLanguage: true };

export function storyLocale(value: string | null | undefined): StoryLocaleCode | undefined {
  const folded = value?.trim().toLowerCase();
  return STORY_LOCALE_CODE.find((item) => item.toLowerCase() === folded);
}

export function storyDirection(locale: string): 'rtl' | 'ltr' {
  return /^(ar|he)(-|$)/i.test(locale) ? 'rtl' : 'ltr';
}

export const translationStatuses: Record<TranslationProposalStatus, string> = {
  Draft: 'Чернова',
  Submitted: 'За преглед',
  ChangesRequested: 'Върнат за корекции',
  Published: 'Публикуван',
  Withdrawn: 'Свален',
};

function languageName(code: string): string {
  try {
    return new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

@Injectable({ providedIn: 'root' })
export class StoryLanguages {
  private readonly api = inject(LocalesService);
  private readonly registry = rxResource({ stream: () => this.api.getLocaleRegistry() });
  private readonly fallback = STORY_LOCALE_CODE.map((code) => ({
    code,
    nativeName: languageName(code),
    direction: storyDirection(code),
  }));
  readonly catalog = computed(() =>
    this.registry.hasValue() ? this.registry.value().storyLocales : this.fallback,
  );

  name(code: string): string {
    const locale = storyLocale(code);
    return this.catalog().find((item) => item.code === locale)?.nativeName ?? languageName(code);
  }
}
