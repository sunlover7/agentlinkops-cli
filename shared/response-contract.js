import {onboardingResponse,siteMonitoringStatus} from './onboarding.js';
import {internalLinkPreviewOutput,internalLinkSnapshotOutput,internalLinkListOutput,internalLinkQueryOutput} from './internal-links-contract.js';
import {profileHistoryOutput,profileHistoryRecordsOutput} from './analytics-history-contract.js';
import {classificationMetadataResponse,classificationMetadataWriteResponse,classificationMetadataOccurrenceResponse,classificationResponse,classificationHistoryResponse,classificationQuoteResponse,classificationJobResponse} from './classification-contract.js';
import {chronologyResponse,assuranceResponse} from './monitoring-read-contract.js';
import {lifecycleOutput} from './lifecycle-contract.js';
import {contactResponses} from './contact-record-contract.js';
import {participationResponses} from './campaign-participation-contract.js';
import {placementPage,placementChange} from './placement-review-contract.js';
import {articleReviewPage} from './article-review-contract.js';
import {prospectResponses} from './campaign-prospect-contract.js';
import {campaignOutcomeResponses} from './campaign-outcome-contract.js';
import {searchConnectionsResponse,searchRowsResponse,searchSyncResponse,searchPropertiesResponse,searchStartResponse,searchConnection,searchImportResponse} from './search-connection-contract.js';
import {linkSummaryResponse} from './link-summary-contract.js';
import {clientReportOutput,clientResultsOutput} from './client-report-contract.js';
import {linkCategoryFields,linkLabelledWatchResponse,linkLabelledWatchesResponse} from './link-category-contract.js';
export {linkSummaryResponse};
import {z} from 'zod';
export const objectResponse=z.looseObject({});
export const pageResponse=z.looseObject({items:z.array(objectResponse),next_cursor:z.string().nullable().optional()});
// Category fields share the documented contract while remaining additive for older
// deployments. List rows may be concise; detailed watch requirements stay separate.
export const watchPageResponse=pageResponse.extend({items:z.array(z.looseObject(linkCategoryFields))});
export const watchResponse=z.looseObject({...linkCategoryFields,id:z.string(),source_url:z.string(),target_url:z.string(),state:z.string(),observation_state:objectResponse});
export const targetResponse=z.looseObject({id:z.string(),url:z.string(),state:z.string(),observation_state:objectResponse});
export const historyResponse=z.looseObject({items:z.array(z.looseObject({id:z.string(),state:z.string(),checked_at:z.string(),result:objectResponse})),next_cursor:z.string().nullable().optional()});
export const jobResponse=z.looseObject({id:z.string(),state:z.enum(['queued','running','succeeded','failed','cancelled'])});
export const observationEvent=z.looseObject({id:z.string(),data:objectResponse});
export const eventFeedResponse=z.looseObject({events:z.array(observationEvent),next_cursor:z.string().nullable(),has_more:z.boolean()});
export const linkChangeReportResponse=z.looseObject({schema_version:z.literal(1),workspace_id:z.string(),project_id:z.string(),coverage_scope:z.literal('retained_event_feed'),
  from:z.string(),as_of:z.string(),through_sequence:z.number().int().nonnegative(),count:z.number().int().nonnegative(),
  limit:z.literal(500),truncated:z.boolean(),complete:z.boolean(),retention_limited:z.boolean(),scan_limit:z.literal(10000),scan_limited:z.boolean(),
  events:z.array(z.looseObject({id:z.string(),workspace_id:z.string(),project_id:z.string(),type:z.enum(['placement_acquired','placement_recovered','placement_lost','prospect_won']),created_at:z.string()})).max(500)});
export const usageResponse=z.looseObject({
  workspace_id:z.string(),period:z.string().regex(/^\d{4}-\d{2}$/),plan:z.string(),
  check_reservations:z.looseObject({reserved:z.number().nonnegative(),consumed:z.number().nonnegative(),released:z.number().nonnegative()}),
  units:z.record(z.string(),z.looseObject({used:z.number().nonnegative()})),
  at_allowance:z.looseObject({note:z.string()}),checkout:z.looseObject({available:z.boolean(),reason:z.string().nullable().optional()}),
});
export const candidateVerificationBatchResponse=z.looseObject({
  schema_version:z.literal(1),id:z.string(),workspace_id:z.string(),project_id:z.string(),run_id:z.string(),
  state:z.enum(['pending','completed','partial','failed']),
  counts:z.object(Object.fromEntries(['rejected','queued','running','succeeded','failed','cancelled'].map(state=>[state,z.number().int().nonnegative()]))),
  items:z.array(z.looseObject({
    ordinal:z.number().int().nonnegative(),candidate_id:z.string(),local_reference:z.string().nullable(),
    job_id:z.string().nullable(),watch_id:z.string().nullable(),
    state:z.enum(['rejected','queued','running','succeeded','failed','cancelled']),error_code:z.string().nullable(),
    observation:z.looseObject({id:z.string(),state:z.string(),reason:z.string().nullable(),checked_at:z.string()}).nullable(),
    usage:z.looseObject({unit:z.literal('source_check'),state:z.string()}).nullable(),
  })).min(1).max(50),
  reservation:z.looseObject({units:z.number().int().nonnegative(),outstanding:z.number().int().nonnegative(),consumed:z.number().int().nonnegative(),released:z.number().int().nonnegative(),period:z.string()}).nullable(),
  replayed:z.boolean().optional(),
});
export const candidateMonitoringResponse=z.looseObject({
  lifecycle:lifecycleOutput.optional(),
  watch:z.looseObject({id:z.string(),source_url:z.string(),target_url:z.string(),status:z.enum(['active','paused']),observation_state:objectResponse}),verification_job_id:z.string(),candidate_id:z.string(),run_id:z.string(),
  local_reference:z.string().nullable(),replayed:z.boolean(),recurring_monitoring_created:z.boolean(),
  enrollment_outcome:z.enum(['created','already_monitored']).optional(),
});
// The registry, both CLI transports and documented responses use the same campaign contracts.
// Discovery permissions are still enforced by the server, independently of response validation.
export const campaignResponses = Object.freeze({
  get_article_reviews:articleReviewPage, manage_article_review:articleReviewPage,
  ...contactResponses, ...prospectResponses, ...campaignOutcomeResponses, ...participationResponses,
});

// Placement disputes have a release gate independent of the contacts capability.
export const placementReviewResponses = Object.freeze({
  get_placement_reviews:placementPage, manage_placement_review:placementChange,
});

/** Network boundary shared by the console and command adapters. Unknown fields survive evolution. */
export function restResponseContract(path,method='GET') {
  const command=path.split('?')[0].match(/^\/v1\/commands\/([^/]+)$/)?.[1];
  if(method==='POST' && Object.hasOwn(campaignResponses,command))return campaignResponses[command];
  if(method==='POST' && Object.hasOwn(placementReviewResponses,command))return placementReviewResponses[command];
  if(/^\/v1\/projects\/[^/]+\/classification-metadata(?:\/(definitions|settings|occurrences))?(?:\?|$)/.test(path))return method==='GET'?(path.split('?')[0].endsWith('/occurrences')?classificationMetadataOccurrenceResponse:classificationMetadataResponse):classificationMetadataWriteResponse;
  if(/^\/v1\/watches\/[^/]+\/classification\/history(?:\?|$)/.test(path))return classificationHistoryResponse;
  if(/^\/v1\/watches\/[^/]+\/classification\/quote(?:\?|$)/.test(path))return classificationQuoteResponse;
  if(/^\/v1\/watches\/[^/]+\/classification\/(?:classify|jobs\/[^/?]+(?:\/reconcile)?)(?:\?|$)/.test(path))return classificationJobResponse;
  if(/^\/v1\/watches\/[^/]+\/classification(?:\/prepare)?(?:\?|$)/.test(path))return classificationResponse;
  const pathname=path.split('?')[0];
  if(pathname==='/v1/onboarding')return onboardingResponse;
  if(pathname==='/v1/site-monitoring')return siteMonitoringStatus;
  if(pathname==='/v1/internal-links/preview'&&method==='POST')return internalLinkPreviewOutput;
  if(pathname==='/v1/internal-links/snapshots')return method==='GET'?internalLinkListOutput:internalLinkSnapshotOutput;
  if(/^\/v1\/internal-links\/snapshots\/[^/]+\/query$/.test(pathname))return internalLinkQueryOutput;
  if(/^\/v1\/internal-links\/snapshots\/[^/]+(?:\/process)?$/.test(pathname))return internalLinkSnapshotOutput;
  if(method==='PUT' && /^\/v1\/watches\/[^/]+\/type$/.test(pathname))return linkLabelledWatchResponse;
  if(method==='POST' && pathname==='/v1/watches/bulk-labels')return linkLabelledWatchesResponse;
  if(['POST','DELETE'].includes(method) && /^\/v1\/watches\/[^/]+\/tags(?:\/[^/]+)?$/.test(pathname))return linkLabelledWatchesResponse;
  if(method==='POST' && /^\/v1\/discovery\/runs\/[^/]+\/verification-batches$/.test(pathname))return candidateVerificationBatchResponse;
  if(method==='GET' && /^\/v1\/discovery\/verification-batches\/[^/]+$/.test(pathname))return candidateVerificationBatchResponse;
  if(method==='POST' && /^\/v1\/discovery\/verifications\/[^/]+\/monitor$/.test(pathname))return candidateMonitoringResponse;
  if(pathname==='/v1/search-connections'&&method==='GET')return /[?&]all=1(?:&|$)/.test(path)?z.looseObject({websites:z.array(z.looseObject({project:z.looseObject({id:z.string()})}))}):searchConnectionsResponse;
  if(pathname==='/v1/search-connections/start'&&method==='POST')return searchStartResponse;
  if(/^\/v1\/search-connections\/[^/]+\/rows$/.test(pathname)&&method==='GET')return searchRowsResponse;
  if(/^\/v1\/search-connections\/[^/]+\/properties$/.test(pathname)&&method==='GET')return searchPropertiesResponse;
  if(/^\/v1\/search-connections\/[^/]+\/sync$/.test(pathname)&&method==='POST')return searchSyncResponse;
  if(/^\/v1\/search-connections\/[^/]+\/property$/.test(pathname)&&method==='PUT')return z.object({connection:searchConnection});
  if(/^\/v1\/search-connections\/[^/]+\/import$/.test(pathname)&&method==='POST')return searchImportResponse;
  if(/^\/v1\/search-connections\/[^/]+\/disconnect$/.test(pathname)&&method==='POST')return z.object({disconnected:z.literal(true),retainedRows:z.literal(true)});
  if(/^\/v1\/search-connections\/[^/]+$/.test(pathname)&&method==='DELETE')return z.object({forgotten:z.literal(true)});
  if(method!=='GET')return objectResponse;
  if(/^\/v1\/watches\/[^/]+\/chronology$/.test(pathname))return chronologyResponse;
  if(/^\/v1\/projects\/[^/]+\/monitoring-assurance$/.test(pathname))return assuranceResponse;
  if(/^\/v1\/(?:watches|targets)\/[^/]+\/history$/.test(pathname))return historyResponse;
  if(/^\/v1\/watches\/[^/]+$/.test(pathname))return watchResponse;
  if(/^\/v1\/targets\/[^/]+$/.test(pathname))return targetResponse;
  if(['/v1/watches','/v1/exports/watches'].includes(pathname))return watchPageResponse;
  if(['/v1/targets','/v1/projects'].includes(pathname))return pageResponse;
  if(pathname==='/v1/usage')return usageResponse;
  if(pathname==='/v1/reports/link-changes')return linkChangeReportResponse;
  if(pathname==='/v1/reports/client')return clientReportOutput;
  if(pathname==='/v1/reports/client-results')return clientResultsOutput;
  if(pathname==='/v1/reports/history')return profileHistoryOutput;
  if(pathname==='/v1/reports/history/records')return profileHistoryRecordsOutput;
  if(pathname==='/v1/reports/summary')return linkSummaryResponse;
  if(['/v1/events','/v1/target-events'].includes(pathname))return eventFeedResponse;
  if(/^\/v1\/(?:jobs|target-jobs)\/[^/]+$/.test(pathname))return jobResponse;
  return objectResponse;
}
