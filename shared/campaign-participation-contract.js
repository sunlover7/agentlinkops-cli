import {z} from 'zod';
import {OUTCOME_KINDS,EMAIL_VALIDITIES,outcomeSource,outcomeEvent} from './campaign-outcome-contract.js';
const id=z.string().trim().min(1).max(200);
const opaque=id.refine(v=>!/[\u0000-\u001f\u007f@]|https?:\/\//i.test(v),'Use an opaque source reference');
export const participationSource=z.strictObject({namespace:opaque,accountRef:opaque,recordRef:opaque});
export const saveParticipationInput=z.strictObject({projectId:id,externalRef:opaque,source:participationSource,watchId:id,contactId:id,campaign:opaque.max(80),revision:z.literal(0)});
export const getParticipationInput=z.strictObject({projectId:id,participationId:id});
export const listParticipationsInput=z.strictObject({projectId:id,watchId:id.optional(),contactId:id.optional(),externalRef:opaque.optional(),campaign:opaque.max(80).optional(),cursor:id.optional().describe('Use next_cursor from the previous page.'),after:id.optional().describe('Compatibility alias for cursor.'),limit:z.number().int().min(1).max(100).default(50)});
export const participationRecord=z.strictObject({id,projectId:id,externalRef:opaque,source:participationSource,watchId:id,contactId:id,campaign:z.string(),bindingRevision:z.uuid(),progress:z.enum(['candidate','requested','pending','declined']),lastContactedAt:z.iso.datetime().nullable(),progressUpdatedAt:z.iso.datetime().nullable(),createdAt:z.iso.datetime(),updatedAt:z.iso.datetime(),contact:z.strictObject({id,revision:z.uuid()}),placement:z.strictObject({externalRef:z.string().nullable(),publisherUrl:z.string(),sourceUrl:z.string().nullable(),targetUrl:z.string(),targetScope:z.string(),archived:z.boolean(),intent:z.string(),verifiedWon:z.boolean(),monitoringEnabled:z.boolean()})});
// This additive route never changes the primary contact or prospect pipeline.
// Publisher-wide restrictions retain the existing canonical-watch route.
export const recordParticipationOutcomeInput=z.strictObject({projectId:id,participationId:id,participationRevision:z.uuid(),watchId:id,contactId:id,contactRevision:z.uuid(),idempotencyKey:opaque,source:outcomeSource,outcome:z.enum(OUTCOME_KINDS),occurredAt:z.iso.datetime(),method:z.enum(['email','contact_url','none']).default('none'),validity:z.enum(EMAIL_VALIDITIES).optional(),restrictionScope:z.enum(['method','contact']).optional()})
 .refine(a=>(a.outcome==='email_health')===(a.validity!==undefined),'Email health requires its classification')
 .refine(a=>a.outcome!=='do_not_contact'||!!a.restrictionScope,'Record the restriction scope')
 .refine(a=>a.outcome==='do_not_contact'||a.restrictionScope===undefined,'Restriction scope belongs to a do-not-contact fact')
 .refine(a=>a.restrictionScope!=='method'||a.method!=='none','Method restrictions require a method')
 .refine(a=>!['bounced','email_health'].includes(a.outcome)||a.method==='email','Email facts require email');
export const participationOutcomeEvent=outcomeEvent.extend({participationId:id,participationRevision:z.uuid()}).strict();
export const listParticipationOutcomesInput=getParticipationInput.extend({cursor:id.optional().describe('Use next_cursor from the previous page.'),after:id.optional().describe('Compatibility alias for cursor.'),limit:z.number().int().min(1).max(100).default(50)}).strict();
export const participationResponses={
 save_campaign_participation:z.strictObject({participation:participationRecord,replayed:z.boolean()}),
 get_campaign_participation:participationRecord,
 list_campaign_participations:z.strictObject({items:z.array(participationRecord),next_cursor:id.nullable().optional(),nextAfter:id.nullable().describe('Compatibility alias for next_cursor.')}),
 record_campaign_participation_outcome:z.strictObject({event:participationOutcomeEvent,replayed:z.boolean(),progressChanged:z.boolean()}),
 list_campaign_participation_outcomes:z.strictObject({items:z.array(participationOutcomeEvent),next_cursor:id.nullable().optional(),nextAfter:id.nullable().describe('Compatibility alias for next_cursor.')}),
};
