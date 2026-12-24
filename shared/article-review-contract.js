import {z} from 'zod';
import {assessment} from './article-assessment.js';

const projectId=z.string().min(1).max(160);
const requestId=z.uuidv7().describe('Create a UUIDv7 within five minutes before starting a review. Use the same review ID for every later action and retry.');
const pageUrl=z.string().min(1).max(2048);
const revision=z.number().int().positive().max(10000);
const request=z.strictObject({
  workspaceId:projectId,projectId,domain:z.string(),prospect:z.null(),requestId,
  issuedAt:z.iso.datetime(),assetUrl:pageUrl,publisherUrl:pageUrl.nullable(),
});
export const getArticleReviews=z.strictObject({
  projectId,requestId:requestId.optional(),pendingOnly:z.boolean().optional(),
  cursor:z.string().max(512).optional(),limit:z.number().int().min(1).max(10).optional(),
});
export const manageArticleReview=z.strictObject({
  projectId,requestId,
  action:z.enum(['request','claim','renew','submit','cancel']),
  assetUrl:pageUrl.optional().describe('For request only. Use a page on this client website.'),
  publisherUrl:pageUrl.nullish().describe('Optional article for request only. Omit to let the agent choose one.'),
  revision:revision.optional().describe('For every transition after request, supply the revision just read.'),
  claimId:z.uuid().optional().describe('For renew and submit, use the original claim operationId from this run.'),
  operationId:z.uuid().optional().describe('Fresh UUID per claim, renewal or submission. Keep it on retry.'),
  answer:assessment.optional().describe('For submit only. Give the evidence for this request, without copying its identity.'),
});
export const articleReviewPage=z.strictObject({
  reviews:z.array(z.strictObject({
    request,status:z.enum(['pending','claimed','returned','cancelled','expired']),
    revision,expiresAt:z.iso.datetime(),leaseUntil:z.iso.datetime().nullable(),
    answer:assessment.extend({request}).nullable(),url:z.string(),
  })),
  next_cursor:z.string().nullable(),nextCursor:z.string().nullable(),
});
