// Storage, supplier calls and historical receipts retain the original source identifiers.
// Customer surfaces describe the evidence source, independently of the upstream contract.
export const BACKLINK_INDEX = 'backlink_index';
export const storedIndexSource = value => value === BACKLINK_INDEX ? 'dataforseo' : value;
export const publicIndexSource = value => value === 'dataforseo' ? BACKLINK_INDEX : value;
export const backlinkIndexMetrics = row => row?.provider_metrics?.backlink_index ?? row?.provider_metrics?.dataforseo;

const versions = new Map([
  ['dataforseo-as-is-v1', 'backlink-index-as-is-v1'],
  ['dataforseo-rank-100-v1', 'backlink-index-rank-100-v1'],
  ['dataforseo-backlinks-live-20261011', 'backlink-index-live-20261011'],
  ['dataforseo-google-organic-live-site-depth10-20261007', 'licensed-search-depth10-20261007'],
  ['dataforseo_id_list_task_get', 'licensed_search_original_request'],
]);
// Free-form imported or authored JSON and retained byte evidence never go through a
// provenance transformation. Receipts continue to bind their original private bytes.
const opaqueFields = new Set(['supplier_metrics','raw_response','rawResponse','raw_fields','metadata','custom_fields','customFields','notes','local_payload','source_reference','snapshot_json']);
const versionFields = new Set(['query_version','band_version','tariff_version','tariffVersion','method']);

function projectFields(value, field) {
  if (Array.isArray(value)) {
    let projected = value;
    for (let i = 0; i < value.length; i++) {
      const item = field === 'providers' ? publicIndexSource(value[i]) : projectFields(value[i]);
      if (item !== value[i]) {
        if (projected === value) projected = value.slice();
        projected[i] = item;
      }
    }
    return projected;
  }
  if (!value || typeof value !== 'object') return value;
  let projected = value;
  for (const [key, original] of Object.entries(value)) {
    // Imported columns and external evidence belong to the customer. Their names and bytes
    // cannot be reinterpreted as AgentLinkOps provenance.
    if (opaqueFields.has(key)) continue;
    // A licensed-search receipt retains the digest of the exact private request.
    // Its customer view contains the search terms and limits, without transport URLs
    // or the supplier-account binding used to reconcile a charge.
    const privateEndpoint = (key === 'request_endpoint' || (key === 'endpoint' && field === 'request'))
      && original === 'https://api.dataforseo.com/v3/serp/google/organic/live/advanced';
    if (privateEndpoint || (field === 'original_charge_proof' && key === 'providerKey')) {
      if (projected === value) projected = {...value};
      delete projected[key];
      continue;
    }
    const wireKey = field === 'provider_metrics' ? publicIndexSource(key) : key;
    let item = original;
    if (typeof original === 'object') item = projectFields(original, key);
    else if (key === 'provider' || key === 'supplier' || key === 'backend' || (key === 'source' && value.data_mode !== undefined)) {
      if (original === 'dataforseo-serp' || (original === 'dataforseo' && (value.lane === 'licensed_site' || key === 'backend'))) item = 'licensed_search';
      else item = publicIndexSource(original);
    } else if (key === 'source_key' && typeof original === 'string' && original.startsWith('["licensed_site","dataforseo",')) {
      item = original.replace('["licensed_site","dataforseo",','["licensed_site","licensed_search",');
    } else if (versionFields.has(key)) item = versions.get(original) ?? original;
    if (wireKey !== key || item !== original) {
      if (projected === value) projected = {...value};
      if (wireKey !== key) delete projected[key];
      projected[wireKey] = item;
    }
  }
  return projected;
}

export function publicIndexProvenance(value) {
  return projectFields(value);
}

// Apply only at the customer read boundary of commands that can return index
// provenance. Signed reports, user-authored CRM payloads and workspace archives
// have their own output contracts and retain their original bytes.
export function publicCommandResult(command, result) {
  if (/(?:^|_)(?:baseline|discovery|backlinks|competitor|rank|overview|classification|placement|profile|citation|index|link_watch|link_watches|opportunity|opportunities)(?:_|$)/.test(command)
    || command === 'monitor_link' || command === 'set_link_type'
    || command === 'get_candidate_verification' || command === 'get_candidate_verification_batch'
    || command === 'get_history' || command === 'get_target_placements') return publicIndexProvenance(result);
  return result;
}
