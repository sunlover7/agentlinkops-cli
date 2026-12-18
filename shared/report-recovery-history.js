import {z} from 'zod';

const timestamp = z.iso.datetime();
const replacement = z.object({
  source_url: z.string(),
  verified_at: timestamp,
  last_checked_at: timestamp,
  last_check: z.enum(['present', 'absent', 'inconclusive']),
}).strict();

export const recoveryHistory = z.object({
  total: z.number().int().nonnegative(),
  truncated: z.boolean(),
  partial: z.boolean(),
  items: z.array(z.object({
    watch_id: z.string(),
    source_url: z.string(),
    lost_at: timestamp,
    restored_at: timestamp.nullable(),
    claim_at: timestamp.nullable(),
    replacements: z.array(replacement).max(5),
    replacements_truncated: z.boolean(),
  }).strict()).max(200),
}).strict();
