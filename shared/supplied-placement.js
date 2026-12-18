import {z} from 'zod';

export const suppliedPlacement=z.strictObject({
  source:z.literal('linkcrm'),
  recordId:z.string().min(1).max(200),
  verifiedAt:z.string().max(35).optional(),
  domainRating:z.strictObject({value:z.number().min(0).max(100),provider:z.string().min(1).max(80).nullable()}).optional(),
  follow:z.enum(['dofollow','nofollow','unknown']).optional(),
  rel:z.array(z.string().regex(/^[a-z0-9_-]{1,40}$/i)).max(20).optional(),
  linkStatus:z.string().min(1).max(80).optional(),
  notes:z.string().max(2000).optional(),
}).describe('Registry-supplied metadata. These fields do not assert AgentLinkOps check results or change watch expectations.');

export const placementImportFields=['domainRating','follow','rel','linkStatus','notes'];
export const placementImportRow=z.strictObject({
  retained:z.array(z.string()),
  skipped:z.array(z.string()),
  unsupported:z.array(z.string()),
  reason:z.literal('placement_source_mismatch').optional(),
});
