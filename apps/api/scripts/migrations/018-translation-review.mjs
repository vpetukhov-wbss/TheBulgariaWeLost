export const translationReviewMigration = {
  id: '018-translation-review',
  version: 18,
  description:
    'Index translation proposals and published translations for editorial review.',
  signature: 'translation-review-v1-queue-indexes',
  indexes: [
    {
      collection: 'translationProposals',
      key: { status: 1, updatedAt: -1, _id: -1 },
      options: { name: 'status_1_updatedAt_-1__id_-1' },
    },
    {
      collection: 'materialTranslations',
      key: { updatedAt: -1, _id: -1 },
      options: {
        name: 'updatedAt_-1__id_-1',
        partialFilterExpression: { publishedRevisionId: { $exists: true } },
      },
    },
  ],
  async up() {},
};
