export const accountDeletionMigration = {
  id: '019-account-deletion',
  version: 19,
  description: 'Index queued media erasures and account translation proposals.',
  signature: 'account-deletion-v1-media-erasures-and-contributor-index',
  indexes: [
    {
      collection: 'mediaUploads',
      key: { accessStatus: 1, erasureAvailableAt: 1, _id: 1 },
      options: {
        name: 'accessStatus_1_erasureAvailableAt_1__id_1',
        partialFilterExpression: { erasureAvailableAt: { $exists: true } },
      },
    },
    {
      collection: 'translationProposals',
      key: { contributorId: 1 },
      options: { name: 'contributorId_1' },
    },
  ],
  async up() {},
};
