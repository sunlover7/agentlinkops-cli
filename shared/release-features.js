// One source-controlled availability decision for the runtime and every published surface.
// Re-enabling requires a coordinated qualified release; env/request values cannot override it.
export const RELEASE_FEATURES = Object.freeze({
  placement_reviews: Object.freeze({
    enabled: false,
    unavailableMessage: 'Placement reviews are unavailable in this release.',
    toolsets: Object.freeze([]),
    commands: Object.freeze(['get_placement_reviews','manage_placement_review']),
    appRoutes: Object.freeze([]), marketingRoutes: Object.freeze([]), docsRoutes: Object.freeze([]),
  }),
  internalLinkAnalysis: Object.freeze({
    enabled: false,
    unavailableMessage: 'Internal link analysis is unavailable in this release.',
    toolsets: Object.freeze(['internal-links']),
    commands: Object.freeze(['preview_internal_link_inventory','create_internal_link_snapshot','process_internal_link_snapshot','get_internal_link_snapshot','list_internal_link_snapshots','query_internal_link_snapshot','start_internal_link_scan','get_internal_link_scan','list_internal_link_scans','control_internal_link_scan','query_internal_link_scan','schedule_internal_link_scans','save_internal_link_change','verify_internal_link_change','list_internal_link_changes','get_internal_link_report']),
    appRoutes: Object.freeze(['internal-links']),
    marketingRoutes: Object.freeze(['internal-link-analysis', 'broken-link-checker', 'vs/screaming-frog']),
    docsRoutes: Object.freeze(['guides/internal-links', 'guides/internal-link-changes']),
  }),
  scheduledCompetitorRefresh: Object.freeze({
    enabled: false,
    unavailableMessage: 'Scheduled competitor refresh is unavailable in this release.',
    toolsets: Object.freeze([]),
    commands: Object.freeze([
      'configure_competitor_refresh',
      'get_competitor_refresh',
      'set_competitor_refresh_paused',
    ]),
    appRoutes: Object.freeze([]),
    marketingRoutes: Object.freeze([]),
    docsRoutes: Object.freeze([]),
  }),
  aiCitations: Object.freeze({
    enabled: false,
    unavailableMessage: 'AI citation collection is unavailable in this release.',
    toolsets: Object.freeze(['citations']),
    commands: Object.freeze([
      'list_citation_watches',
      'sync_citation_epochs',
      'list_citation_epochs',
      'list_citation_observations',
      'get_citation_evidence',
      'ingest_citation_evidence',
      'list_citation_events',
    ]),
    retainedCommands: Object.freeze([
      'list_citation_watches',
      'list_citation_epochs',
      'list_citation_observations',
      'get_citation_evidence',
      'list_citation_events',
    ]),
    appRoutes: Object.freeze(['citations']),
    marketingRoutes: Object.freeze([]),
    docsRoutes: Object.freeze([
      'reference/local/citation-alert',
      'reference/local/citation-doctor',
      'reference/local/citation-export-sources',
      'reference/local/citation-gap',
      'reference/local/citation-help',
      'reference/local/citation-inventory',
      'reference/local/citation-login',
      'reference/local/citation-logout',
      'reference/local/citation-panel',
      'reference/local/citation-report',
      'reference/local/citation-run',
      'reference/local/citation-sessions',
      'reference/local/citation-sweep',
      'reference/local/citation-sync',
      'reference/local/citation-watch',
    ]),
  }),
  rankSchedules: Object.freeze({
    enabled: false,
    unavailableMessage: 'Scheduled rank collection is unavailable in this release.',
    toolsets: Object.freeze(['rank']),
    commands: Object.freeze([
      'create_rank_schedule',
      'list_rank_schedules',
      'get_rank_schedule',
      'update_rank_schedule',
      'list_rank_history',
    ]),
    retainedCommands: Object.freeze(['list_rank_schedules', 'get_rank_schedule', 'update_rank_schedule', 'list_rank_history']),
    appRoutes: Object.freeze([]),
    marketingRoutes: Object.freeze([]),
    docsRoutes: Object.freeze([]),
  }),
});
export const releaseFeatureEnabled = (id, features = RELEASE_FEATURES) => features[id]?.enabled === true;
export const alertCategoryAvailable = category =>
  category !== 'competitors' || releaseFeatureEnabled('scheduledCompetitorRefresh');
export const alertCategoriesAccepted = (requested, retained) =>
  requested.every(category => alertCategoryAvailable(category) || retained.includes(category));
export const alertCategoryDescription = alertCategoryAvailable('competitors')
  ? 'Alert event categories.'
  : 'Alert event categories. The competitors value is accepted only when retaining a saved preference.';
export function toolsetAvailable(toolset, features = RELEASE_FEATURES) {
  return Object.values(features).every(feature => feature.enabled || !feature.toolsets.includes(toolset));
}
export function disabledCommandFeature(name, features = RELEASE_FEATURES) {
  return Object.values(features).find(feature => !feature.enabled && feature.commands.includes(name));
}
export function disabledCommandArgumentFeature(name, input, features = RELEASE_FEATURES) {
  if (name === 'anchor_evidence' && input?.subject === 'citation' && !releaseFeatureEnabled('aiCitations', features)) return features.aiCitations;
  if (name === 'update_rank_schedule' && !releaseFeatureEnabled('rankSchedules', features)
    && (input?.state !== 'paused' || input.alerts !== undefined || input.staleAfterSeconds !== undefined)) return features.rankSchedules;
}
export function commandAvailable(name, features = RELEASE_FEATURES) {
  return disabledCommandFeature(name, features) === undefined;
}
export function appRouteAvailable(route, features = RELEASE_FEATURES) {
  return Object.values(features).every(feature => feature.enabled || !feature.appRoutes.includes(route));
}
export function marketingRouteAvailable(route, features = RELEASE_FEATURES) {
  const slug = route.replace(/^\/+|\/+$/g, '');
  return Object.values(features).every(feature => feature.enabled || !feature.marketingRoutes.includes(slug));
}
export function docsRouteAvailable(route, features = RELEASE_FEATURES) {
  const normalized = route.replace(/^\/+|\/+$/g, '').replace(/\.mdx?$/, '');
  if (normalized.startsWith('reference/commands/')) return commandAvailable(normalized.slice('reference/commands/'.length), features);
  return Object.values(features).every(feature => feature.enabled || !feature.docsRoutes.includes(normalized));
}
export function filterDocumentationNavigation(value, features = RELEASE_FEATURES) {
  if (typeof value === 'string') return docsRouteAvailable(value, features) ? value : undefined;
  if (Array.isArray(value)) return value.map(item => filterDocumentationNavigation(item, features)).filter(item => item !== undefined);
  if (!value || typeof value !== 'object') return value;
  const result = { ...value };
  for (const key of ['tabs', 'groups', 'pages']) if (Array.isArray(value[key])) result[key] = filterDocumentationNavigation(value[key], features);
  if (['tabs', 'groups', 'pages'].some(key => Array.isArray(result[key]) && result[key].length === 0)) return undefined;
  return result;
}
