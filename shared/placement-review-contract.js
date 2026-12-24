import { z } from 'zod';

const id = z.string().min(1).max(200).regex(/^[^\s\x00-\x1f\x7f]+$/);
const outcome = z.enum(['present','confirmed_missing']);
const action = z.enum(['open','assign','reopen','resolve']);
export const findPlacementReviews = z.strictObject({
  projectId:id, watchId:id.optional(), limit:z.number().int().min(1).max(50).optional(),
  before:z.number().int().positive().optional(), after:id.optional(),
});
export const changePlacementReview = z.strictObject({
  projectId:id, watchId:id, observationId:id, revision:z.number().int().nonnegative(),
  action, assigneeId:id.optional(), outcome:outcome.optional(),
});
export const placementChange = z.strictObject({
  watchId:id, revision:z.number().int().positive(), action, status:z.enum(['open','resolved']),
  actorId:id, ownerId:id, observationId:id, recordedAt:z.string(), checkedAt:z.string(), outcome:outcome.nullable(),
});
export const placementPage = z.strictObject({
  items:z.array(placementChange.extend({
    revision:z.number().int().nonnegative(), action:action.nullable(), status:z.enum(['none','open','resolved']),
    ownerId:id.nullable(), actorId:id.nullable(), observationId:id.nullable(), recordedAt:z.string().nullable(),
    checkedAt:z.string().nullable(), sourceUrl:z.string(), targetUrl:z.string(), currentState:z.string(),
    latestObservationId:id.nullable(), canAssign:z.boolean(), canResolve:z.boolean(),
  })), nextBefore:z.number().int().positive().nullable(), nextAfter:id.nullable(),
});
