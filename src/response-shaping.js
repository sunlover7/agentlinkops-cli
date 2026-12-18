// DP-0036-T15: response shaping. A list or report command whose rows carry evidence has a
// reviewed CONCISE projection: the fields an agent needs to decide and to call next, with the
// observation facts the unknown-versus-absent rule depends on always kept (state, uncertain,
// the latest attempt and its reason, the last verified observation). MCP and code mode default
// to concise; REST and the CLI default to detailed; every caller can ask for either with
// `format`. Rows only are projected: top-level envelope fields (cursors, coverage, counts,
// reservations, run and inventory metadata) are never dropped. Rules: AGENT-SURFACE-CONTRACT.md.

export const FORMATS = ['concise','detailed'];

const pick = (row, keys) => Object.fromEntries(keys.filter(key => row[key] !== undefined).map(key => [key, row[key]]));
// The evidence core of an observation_state or an attempt: never more than these, never less.
const attempt = value => value && typeof value === 'object' ? pick(value, ['state','reason','checkedAt','httpStatus','occurrenceCount','checkerVersion']) : value;
export function conciseObservationState(state) {
  if (!state || typeof state !== 'object') return state ?? {};
  const out = pick(state, ['state','wasEverPresent','uncertain','checked_at','reason','confirmedState','lastChangedAt','firstAbsentAt','consecutiveAbsent','nextCheckAt','lastSuccessfulAt','lastHealthyAt','firstUnavailableAt','unavailableCount','retryNotBefore']);
  if (state.latestAttempt !== undefined) out.latestAttempt = attempt(state.latestAttempt);
  if (state.lastSuccessfulObservation !== undefined) out.lastSuccessfulObservation = attempt(state.lastSuccessfulObservation);
  if (state.lastSuccessfulObservationSameAsLatestAttempt !== undefined) out.lastSuccessfulObservationSameAsLatestAttempt = state.lastSuccessfulObservationSameAsLatestAttempt;
  return out;
}
const withState = (row, keys) => ({ ...pick(row, keys), observation_state: conciseObservationState(row.observation_state) });
const categoryFields=['category_contract','chosen_category','page_assessment','display_category'];
// DP-0063-T11: the concise link row an agent pages through. Rows share the caller's workspace, so
// workspace_id stays in detailed rows only; null and empty fields are left out; the four category
// fields are left out together only when there is nothing to say (a loaded assessment that was
// never started, no deliberate choice, no assessed role, no assessment job; an assessment that could
// not be loaded is unknown and stays); and observation_state drops what repeats elsewhere in the row:
// nextCheckAt (next_check_at), lastChangedAt (the change feed), wasEverPresent when the link is
// present, confirmedState equal to state, a zero absence streak, and a latest attempt that is the
// last successful observation and agrees with state. State, uncertainty, checked_at, reasons and
// any differing or failed attempt always stay, so unknown is never shown as missing.
const filled = value => value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0);
const noCategory = row => row.page_assessment?.status === 'ready' && row.page_assessment?.reason === 'NOT_CLASSIFIED'
  && row.chosen_category?.intent === 'automatic' && row.display_category?.source === 'none'
  && !(row.page_assessment?.roles?.length) && !(row.page_assessment?.job_count > 0) && !(row.page_assessment?.pending_count > 0) && !(row.page_assessment?.failed_count > 0);
const conciseLinkState = state => {
  const out = conciseObservationState(state);
  if (!state || typeof state !== 'object') return out;
  delete out.nextCheckAt; delete out.lastChangedAt;
  if (out.state === 'present' && out.wasEverPresent === true) delete out.wasEverPresent;
  if (out.confirmedState === out.state) delete out.confirmedState;
  if (out.consecutiveAbsent === 0) { delete out.consecutiveAbsent; if (out.firstAbsentAt == null) delete out.firstAbsentAt; }
  const attempt = out.latestAttempt;
  if (out.lastSuccessfulObservationSameAsLatestAttempt === true && attempt?.state === out.state && !attempt?.reason) { delete out.latestAttempt; delete out.lastSuccessfulObservationSameAsLatestAttempt; }
  return Object.fromEntries(Object.entries(out).filter(([, value]) => filled(value)));
};
const conciseLinkRow = row => {
  const keep = ['id','project_id','source_url','target_url','status','state','next_check_at','local_reference','intent','outreachStatus','lastContactedAt','campaign',...(noCategory(row) ? [] : categoryFields)];
  return { ...Object.fromEntries(Object.entries(pick(row, keep)).filter(([, value]) => filled(value))), observation_state: conciseLinkState(row.observation_state) };
};
// Write receipts keep the fields needed to join inputs, reconcile the saved
// change and decide whether a first check was queued or deferred.
const watchWriteFields = ['id','project_id','status','state','cadence_seconds','archived_at','expected_anchor',
  'expected_rel','local_reference','intent','outreachStatus','lastContactedAt','campaign','created','next_check_at',
  'initial_check','note','marked_fine'];
const conciseWatchWrite = watch => ({
  ...pick(watch, watchWriteFields),
  observation_state: pick(watch.observation_state ?? {}, ['wasEverPresent','uncertain']),
});
const watchWriteRow = row => row.watch ? {...row,watch:conciseWatchWrite(row.watch)} : row;
// An event snapshot (shared/observation-event.js) minus the occurrence list, expectations and
// signatures: the state, uncertainty, check state, reason, status and timing stay.
const conciseSnapshot = snapshot => snapshot && typeof snapshot === 'object'
  ? pick(snapshot, ['state','wasEverPresent','uncertain','check_state','reason','checked_at','http_status','occurrence_count','occurrences_truncated','source_url','target_url','url','next_check_at','watch_id','target_id'])
  : snapshot;
// A retained citation event is a comparison, not a link snapshot. Keep its sample
// sizes, uncertainty and observation lookup together with the feed checkpoint.
const epochFields = ['epoch_id','k','n','unknowns','at'];
const citationFields = {
  current: epochFields, baseline: epochFields,
  comparison: ['verdict','interval','alpha','comparisons','method','ordinal','family_alpha','correction','assumptions'],
  evidence: ['retained_observations_endpoint','project_id','epoch_id'],
};
function conciseEventData(data) {
  if (!data || typeof data !== 'object') return data;
  const out = pick(data, ['observation_id','evidence_key','state','reason','cell_id']);
  for (const key of ['before','after']) if (data[key] !== undefined) out[key] = conciseSnapshot(data[key]);
  for (const [key, fields] of Object.entries(citationFields)) {
    if (data[key] && typeof data[key] === 'object') out[key] = pick(data[key], fields);
  }
  return out;
}
const observationResult = result => result && typeof result === 'object'
  ? { ...pick(result, ['state','reason','checkedAt','httpStatus','checkerVersion','evidence','redirects']), occurrenceCount: result.occurrenceCount ?? result.occurrences?.length ?? 0 }
  : result;

// One entry per shaped command: which array holds the rows and how a row is projected. The
// `keeps` list is what the docs and the tests read; `row` is the projection itself.
export const SHAPES = {
  import_link_watches: {rows:'rows', keeps:['index','error',`watch (${watchWriteFields.join(', ')}, wasEverPresent, uncertain)`], row:watchWriteRow, defaultFormat:'detailed'},
  update_link_watch: {rows:'rows', keeps:['index','watchId','error',`watch (${watchWriteFields.join(', ')}, wasEverPresent, uncertain)`], row:watchWriteRow, record:conciseWatchWrite, defaultFormat:'detailed'},
  list_rank_history: { rows: 'items', keeps: ['overview_run_id','slot_at','rank','observed_at','retrieved_at','freshness','outcome','execution','cost'],
    row: r => pick(r, ['overview_run_id','slot_at','rank','observed_at','retrieved_at','freshness','outcome','execution','cost']) },
  list_link_watches: { rows: 'items', keeps: ['id','project_id','source_url','target_url','status','state','observation_state (state, uncertain, checked_at, reason and any differing attempt)','next_check_at','local_reference','intent','outreachStatus','lastContactedAt','campaign','category fields when any classification exists (empty ones are omitted)'], row: conciseLinkRow },
  list_targets: { rows: 'items', keeps: ['id','project_id','url','status','state','observation_state','next_check_at'], row: r => withState(r, ['id','project_id','url','status','state','next_check_at']) },
  get_target_placements: { rows: 'items', keeps: ['id','source_url','target_url','target_scope','status','state'], row: r => pick(r, ['id','source_url','target_url','target_scope','status','state']) },
  list_check_jobs: { rows: 'items', keeps: ['id','project_id','state','type','watch_id','target_id','attempt_count','error_code','created_at','completed_at'], row: r => pick(r, ['id','project_id','state','type','watch_id','target_id','attempt_count','error_code','created_at','completed_at']) },
  get_history: { rows: 'items', keeps: ['id','state','reason','checked_at','job_id','evidence_key','result (state, reason, checkedAt, httpStatus, checkerVersion, evidence, redirects, occurrenceCount)'], row: r => ({ ...pick(r, ['id','state','reason','checked_at','job_id','evidence_key']), result: observationResult(r.result) }) },
  list_events: { rows: 'events', keeps: ['id','project_id','type','watch_id','target_id','created_at','cursor','data (before and after snapshots without occurrences, expectations and signatures, state, reason, observation_id, evidence_key, citation cell_id, current, baseline, comparison and evidence)'],
    row: r => ({ ...pick(r, ['id','project_id','type','watch_id','target_id','created_at','cursor']), data: conciseEventData(r.data) }) },
  list_discovery_candidates: { rows: 'items', keeps: ['id','source_url','target_url','anchor','dofollow','provider_last_seen','verification_status','verified_at','observation_id'], row: r => pick(r, ['id','source_url','target_url','anchor','dofollow','provider_last_seen','verification_status','verified_at','observation_id']) },
  list_competitor_inventory_rows: { rows: 'items', keeps: ['id','source_url','target_url','anchor','dofollow','provider_last_seen','verification_status','observation_id','member_role'], row: r => pick(r, ['id','source_url','target_url','anchor','dofollow','provider_last_seen','verification_status','observation_id','member_role']) },
  get_candidate_verification_batch: { rows: 'items', keeps: ['ordinal','candidate_id','local_reference','job_id','watch_id','state','error_code','observation','usage'], row: r => pick(r, ['ordinal','candidate_id','local_reference','job_id','watch_id','state','error_code','observation','usage']) },
};
export const SHAPED_COMMANDS = Object.keys(SHAPES);

// Apply the requested (or defaulted) format. Detailed returns the data untouched apart from
// `defaults_applied`; concise projects the rows. Both formats say which defaults were applied.
export function shapeResponse(name, data, { format = null, defaultFormat = 'detailed' } = {}) {
  const shape = SHAPES[name];
  if (!shape || !data || typeof data !== 'object' || Array.isArray(data)) return data;
  if (!format && shape.defaultFormat) return data;
  const applied = format ?? defaultFormat;
  const defaults = format ? {} : { format: applied };
  if (applied === 'concise' && shape.record && !Array.isArray(data[shape.rows])) return {...shape.record(data), defaults_applied:defaults};
  if (applied !== 'concise' || !Array.isArray(data[shape.rows])) return { ...data, defaults_applied: defaults };
  return { ...data, [shape.rows]: data[shape.rows].map(row => row && typeof row === 'object' ? shape.row(row) : row), defaults_applied: defaults };
}
