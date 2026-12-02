const indexes = [
  {
    collection: 'materialTranslations',
    key: { materialId: 1, locale: 1 },
    options: { name: 'materialId_1_locale_1', unique: true },
  },
  {
    collection: 'translationProposals',
    key: { translationId: 1, contributorId: 1 },
    options: { name: 'translationId_1_contributorId_1', unique: true },
  },
  {
    collection: 'translationRevisions',
    key: { proposalId: 1, revisionNumber: 1 },
    options: { name: 'proposalId_1_revisionNumber_1', unique: true },
  },
];

export const materialTranslationsMigration = {
  id: '017-material-translations',
  version: 17,
  description: 'Create unique language, contributor and revision indexes.',
  signature:
    'material-translations-v1-independent-proposals-and-public-pointer',
  indexes,
  async up() {},
};
