import {z} from 'zod';

const id=z.string().trim().min(1).max(200);
const text=max=>z.string().trim().max(max).refine(v=>!/[\u0000-\u001f\u007f]/.test(v),'Control characters are not allowed');
export const prospectRevision=z.union([z.literal(0),z.uuid()]);
export const manualProspectStatuses=['candidate','requested','pending','declined','abandoned'];
export const prospectSourceFields={sourceUrl:z.string().max(2048).nullable().optional(),publisherUrl:z.string().max(2048).optional(),targetUrl:z.string().max(2048),targetScope:z.enum(['exact','domain','subdomain','path']).optional()};
export const saveProspectInput=z.object({projectId:id,externalRef:text(200).min(1).refine(v=>!/@|https?:\/\//i.test(v),'Use an opaque source record reference'),revision:z.literal(0),...prospectSourceFields,replacesWatchId:id.optional().describe('Original placement with a confirmed loss in this website. The new placement keeps its destination.'),campaign:text(80).nullable().optional(),context:text(1000).nullable().optional(),expectedAnchor:text(1000).nullable().optional()}).strict();
const prospectIdentity=z.object({projectId:id,watchId:id}).strict();
const includeCampaignReview=z.boolean().optional().describe('Include publication review and replacement status without the original watch ID.');
export const getProspectInput=prospectIdentity.extend({includeCampaignReview});
const publisherDomain=text(253).min(1).describe('Exact publisher hostname, such as publisher.example.org.');
export const listProspectsInput=z.object({projectId:id,includeCampaignReview,view:z.enum(['active','won','closed','all']).default('active'),externalRef:text(200).min(1).refine(v=>!/@|https?:\/\//i.test(v),'Use an opaque source record reference').optional(),contactId:id.optional(),publisherDomain:publisherDomain.optional(),campaign:text(80).optional(),cursor:z.string().max(1200).optional().describe('Use next_cursor from the previous page.'),after:z.string().max(1200).optional().describe('Compatibility alias for cursor.'),limit:z.number().int().min(1).max(100).default(50)}).strict();
export const updateProspectInput=prospectIdentity.extend({revision:z.uuid(),sourceUrl:prospectSourceFields.sourceUrl,publisherUrl:prospectSourceFields.publisherUrl,targetUrl:prospectSourceFields.targetUrl.optional(),targetScope:prospectSourceFields.targetScope,campaign:text(80).nullable().optional(),context:text(1000).nullable().optional(),expectedAnchor:text(1000).nullable().optional(),outreachStatus:z.enum(manualProspectStatuses).optional(),archived:z.boolean().optional()}).strict();
export const setProspectMonitoringInput=prospectIdentity.extend({revision:z.uuid(),enabled:z.boolean(),cadenceSeconds:z.number().int().min(3600).max(2592000).optional()}).strict();
export const verifyProspectInput=prospectIdentity.extend({revision:z.uuid().optional(),idempotencyKey:text(200).min(1)}).strict();
export const getProspectVerificationInput=z.object({projectId:id,watchId:id.optional(),idempotencyKey:verifyProspectInput.shape.idempotencyKey}).strict();
export const getProspectVerificationsInput=z.strictObject({
 projectId:id,
 idempotencyKeys:z.array(verifyProspectInput.shape.idempotencyKey).min(1).max(20),
});
export const lookupCampaignRecordsInput=z.strictObject({
 projectId:id,
 queries:z.array(text(2048).min(1)).min(1).max(20).describe('Publisher hostnames or exact source URLs. A hostname matches its plain and www forms. Other subdomains use their own hostname.'),
 limit:z.number().int().min(1).max(10).default(5).describe('Maximum matches per record type per query.'),
});
export const saveProspectRow=saveProspectInput.omit({projectId:true,revision:true});
export const verifyProspectRow=verifyProspectInput.omit({projectId:true});
const batchRows=row=>z.array(z.union([row,z.unknown()])).min(1).max(20);
export const saveProspectsInput=z.object({
 projectId:id,rows:batchRows(saveProspectRow),
 dedupeByPublisherDomain:z.boolean().optional().describe('Skip a publisher hostname already saved or monitored in this project.'),
}).strict();
export const quoteProspectVerificationsInput=z.object({projectId:id,rows:batchRows(verifyProspectRow)}).strict();
export const verifyProspectsInput=quoteProspectVerificationsInput.extend({
 maxNewChecks:z.number().int().min(0).max(20).describe('Assign this many new-check slots to the first distinct watch IDs and keys in order. A replay keeps its slot and spends no checks.'),
}).strict();


export const publicationReview=z.discriminatedUnion('kind',[
 z.strictObject({kind:z.literal('promise'),eventId:id,date:z.iso.date(),timeZone:id,dueAt:z.iso.datetime(),due:z.boolean()}),
 z.strictObject({kind:z.literal('claim'),eventId:id}),
]);
export const prospectRecord=z.object({
 publicationReview:publicationReview.optional(),
 isReplacement:z.boolean().optional(),
 id,watchId:id,projectId:id,replacesWatchId:id.optional(),externalRef:z.string().nullable(),revision:z.uuid(),sourceKind:z.enum(['publisher','page']),sourceUrl:z.string().nullable(),publisherUrl:z.string(),targetUrl:z.string(),targetScope:z.string(),campaign:z.string().nullable(),context:z.string().nullable(),outreachStatus:z.string().nullable(),progress:z.string().nullable(),intent:z.string(),archived:z.boolean(),expectedAnchor:z.string().nullable(),lastContactedAt:z.string().nullable(),createdAt:z.string(),updatedAt:z.string(),
 contact:z.object({id,name:z.string(),revision:z.uuid()}).nullable(),contactId:id.nullable(),associationRevision:prospectRevision,contactLink:z.object({watchId:id,contactId:id.nullable(),revision:prospectRevision}),latestOutcome:z.unknown().nullable(),contactAttention:z.unknown().nullable().optional(),
 monitoring:z.object({enabled:z.boolean(),enrolled:z.boolean(),status:z.enum(['active','paused']),cadenceSeconds:z.number(),nextCheckAt:z.string().nullable()}),
 evidence:z.object({state:z.string(),complete:z.boolean(),wasEverPresent:z.boolean(),confirmedLost:z.boolean(),checkedAt:z.string().nullable(),confirmedAt:z.string().nullable(),verifiedWon:z.boolean()}),
}).strict();
export const prospectMutationOutput=z.object({prospect:prospectRecord,replayed:z.boolean()}).strict();
export const prospectVerificationOutput=z.object({watchId:id,jobId:id,state:z.string(),errorCode:z.string().nullable(),replayed:z.boolean(),recurringMonitoringCreated:z.literal(false),usage:z.object({unit:z.literal('source_check'),units:z.literal(1)}),prospect:prospectRecord}).strict();
const rowIndex=z.number().int().min(0).max(19);
const rowError=z.object({code:z.string(),message:z.string(),details:z.unknown().optional()});
const verificationReceipt=z.object({watchId:id,jobId:id,state:z.string(),errorCode:z.string().nullable(),
 usage:z.object({unit:z.literal('source_check'),units:z.number().int(),state:z.string(),period:z.string()}).nullable()});
const verificationRow=z.object({index:rowIndex,watchId:id.optional(),idempotencyKey:z.string().optional()});
const verificationError=verificationRow.extend({status:z.literal('rejected'),error:rowError});
const saveProspectsOutput=z.object({items:z.array(z.discriminatedUnion('status',[
 z.object({index:rowIndex,externalRef:z.string(),status:z.enum(['saved','replayed','duplicate_publisher']),watchId:id}),
 z.object({index:rowIndex,externalRef:z.string().optional(),status:z.literal('rejected'),error:rowError}),
]))});
const getVerificationOutput=z.object({receipt:verificationReceipt.nullable()});
const getVerificationsOutput=z.object({items:z.array(z.object({idempotencyKey:z.string(),receipt:verificationReceipt.nullable()}))});
const lookupMatch=z.object({id,watchId:id.nullable()});
const lookupGroup=z.object({items:z.array(lookupMatch),hasMore:z.boolean()});
const lookupCampaignRecordsOutput=z.object({
 projectId:id,
 items:z.array(z.object({query:z.string(),prospects:lookupGroup,contacts:lookupGroup,outcomes:lookupGroup,watches:lookupGroup})),
});
const quoteVerificationsOutput=z.object({
 items:z.array(z.discriminatedUnion('status',[
  verificationRow.extend({status:z.literal('new_check')}),
  verificationRow.extend({status:z.literal('replayed'),jobId:id}),
  verificationRow.extend({status:z.literal('same_request')}),
  verificationError,
 ])),
 newChecks:z.number().int(),canAfford:z.boolean(),estimatedAt:z.string(),
 budget:z.object({remainingSourceChecks:z.number().nullable(),remainingSource:z.enum(['unlimited','workspace_month','billing_period','both','billing_hold']),resetsAt:z.string().nullable(),remainingSharedCredits:z.number().nullable(),sharedCreditPeriodEndsAt:z.string().nullable()}),
});
const verifyProspectsOutput=z.object({
 items:z.array(z.discriminatedUnion('status',[
  verificationRow.extend({status:z.enum(['queued','replayed']),receipt:verificationReceipt}),
  verificationError,
 ])),
 newChecks:z.number().int(),recurringMonitoringCreated:z.literal(false),
});
export const prospectResponses={list_prospects:z.object({items:z.array(prospectRecord),next_cursor:z.string().nullable().optional(),nextAfter:z.string().nullable().describe('Compatibility alias for next_cursor.')}),get_prospect:prospectRecord,save_prospect:prospectMutationOutput,update_prospect:prospectMutationOutput,set_prospect_monitoring:prospectMutationOutput,verify_prospect:prospectVerificationOutput,save_prospects:saveProspectsOutput,get_prospect_verification:getVerificationOutput,get_prospect_verifications:getVerificationsOutput,lookup_campaign_records:lookupCampaignRecordsOutput,quote_prospect_verifications:quoteVerificationsOutput,verify_prospects:verifyProspectsOutput};
