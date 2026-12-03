import type { StoryLocaleCode } from '../locales/locale-registry';
import type { PublicMaterialDto } from './dto/material.dto';
import type { TranslationContent } from './persistence/translation.schema';

export function materialPath(slug: string, locale?: StoryLocaleCode): string {
  const path = `/materials/${encodeURIComponent(slug)}`;
  return locale ? `${path}/${locale}` : path;
}

export const archiveSiteName = 'България, която изгубихме';

const attributeEscapes: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => attributeEscapes[character]!);

export function materialShareHtml(
  material: PublicMaterialDto,
  frontendDomain: string,
  available: readonly StoryLocaleCode[],
  translation?: { locale: StoryLocaleCode; content: TranslationContent },
): string {
  const episode = material.type === 'Episode';
  const title = escapeHtml(
    `${translation?.content.title ?? material.content.title} · ${archiveSiteName}`,
  );
  const summary = translation
    ? translation.content.summary
    : material.content.summary?.trim() || material.content.subtitle;
  const description = escapeHtml(
    (
      summary?.trim() ||
      (episode
        ? 'Епизод от българския архив.'
        : 'Материал от българския архив.')
    ).slice(0, 160),
  );
  const absolute = (locale?: StoryLocaleCode) =>
    escapeHtml(
      new URL(materialPath(material.slug, locale), frontendDomain).href,
    );
  const canonical = absolute(translation?.locale);
  const original = absolute();
  const alternates = [
    [material.language, original],
    ...available.map((locale) => [locale, absolute(locale)]),
    ['x-default', original],
  ];
  const image = escapeHtml(
    new URL('/assets/episode-share.png', frontendDomain).href,
  );
  return [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}">`,
    `<link rel="canonical" href="${canonical}">`,
    ...alternates.map(
      ([language, href]) =>
        `<link rel="alternate" hreflang="${escapeHtml(language)}" href="${href}">`,
    ),
    '<meta property="og:type" content="article">',
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${description}">`,
    `<meta property="og:url" content="${canonical}">`,
    ...(episode
      ? [
          `<meta property="og:image" content="${image}">`,
          '<meta property="og:image:width" content="1200">',
          '<meta property="og:image:height" content="630">',
          '<meta property="og:image:alt" content="България, която изгубихме · Дигитален архив">',
          '<meta name="twitter:card" content="summary_large_image">',
        ]
      : []),
  ].join('\n');
}
