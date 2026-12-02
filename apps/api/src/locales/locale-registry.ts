export const STORY_LOCALES = [
  { code: 'bg', nativeName: 'Български', direction: 'ltr' },
  { code: 'en', nativeName: 'English', direction: 'ltr' },
  { code: 'ru', nativeName: 'Русский', direction: 'ltr' },
  { code: 'de', nativeName: 'Deutsch', direction: 'ltr' },
  { code: 'fr', nativeName: 'Français', direction: 'ltr' },
  { code: 'it', nativeName: 'Italiano', direction: 'ltr' },
  { code: 'es', nativeName: 'Español', direction: 'ltr' },
  { code: 'ar', nativeName: 'العربية', direction: 'rtl' },
  { code: 'zh-Hans', nativeName: '简体中文', direction: 'ltr' },
  { code: 'ja', nativeName: '日本語', direction: 'ltr' },
  { code: 'he', nativeName: 'עברית', direction: 'rtl' },
  { code: 'el', nativeName: 'Ελληνικά', direction: 'ltr' },
  { code: 'tr', nativeName: 'Türkçe', direction: 'ltr' },
  { code: 'ro', nativeName: 'Română', direction: 'ltr' },
  { code: 'uk', nativeName: 'Українська', direction: 'ltr' },
  { code: 'pl', nativeName: 'Polski', direction: 'ltr' },
  { code: 'sr-Cyrl', nativeName: 'Српски', direction: 'ltr' },
  { code: 'pt', nativeName: 'Português', direction: 'ltr' },
  { code: 'ko', nativeName: '한국어', direction: 'ltr' },
  { code: 'hi', nativeName: 'हिन्दी', direction: 'ltr' },
] as const;

export type StoryLocale = (typeof STORY_LOCALES)[number];
export type StoryLocaleCode = StoryLocale['code'];
export const STORY_LOCALE_CODES = STORY_LOCALES.map(({ code }) => code);

export const INTERFACE_LOCALE_CODES = [
  'bg',
  'en',
] as const satisfies readonly StoryLocaleCode[];
export type InterfaceLocaleCode = (typeof INTERFACE_LOCALE_CODES)[number];
export const DEFAULT_INTERFACE_LOCALE: InterfaceLocaleCode = 'bg';

export function normalizeLocaleCode(
  value: unknown,
  allowedCodes: readonly string[],
): unknown {
  if (typeof value !== 'string') return value;
  const folded = value.trim().toLowerCase();
  return allowedCodes.find((code) => code.toLowerCase() === folded) ?? value;
}
