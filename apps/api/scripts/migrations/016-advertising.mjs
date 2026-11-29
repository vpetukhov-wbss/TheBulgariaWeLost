export const advertisingMigration = {
  id: '016-advertising',
  version: 16,
  description:
    'Index campaign delivery and idempotent daily advertising metrics.',
  signature: 'advertising-v1',
  indexes: [
    {
      collection: 'advertisers',
      key: { name: 1, _id: 1 },
      options: { name: 'name_1__id_1' },
    },
    {
      collection: 'ad_campaigns',
      key: {
        placement: 1,
        contextId: 1,
        reviewStatus: 1,
        startsAt: -1,
        _id: 1,
      },
      options: {
        name: 'placement_1_contextId_1_reviewStatus_1_startsAt_-1__id_1',
      },
    },
    {
      collection: 'ad_daily_metrics',
      key: { campaignId: 1, day: 1, placement: 1 },
      options: { name: 'campaignId_1_day_1_placement_1', unique: true },
    },
    {
      collection: 'ad_interaction_receipts',
      key: { expiresAt: 1 },
      options: { name: 'expiresAt_1', expireAfterSeconds: 0 },
    },
  ],
  async up() {},
};
