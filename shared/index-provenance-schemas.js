import {z} from 'zod';
import {BACKLINK_INDEX,publicIndexSource} from './index-provenance.js';

// Historical records and callers still validate. JSON Schema advertises the public spelling.
export function sourceOptions(stored, wire = stored.map(publicIndexSource)) {
  const error = () => 'Choose one of: ' + wire.join(', ');
  return z.enum([...new Set([...wire,...stored])], {error}).meta({enum:wire});
}
export const indexSource = sourceOptions(['dataforseo'], [BACKLINK_INDEX]);

export function metricOptions(metrics, ...otherSources) {
  const current = z.strictObject({backlink_index:metrics.describe('Metrics reported by the backlink index.')});
  const legacy = z.strictObject({dataforseo:metrics});
  const visible = [current,...otherSources];
  const {anyOf} = z.toJSONSchema(z.union(visible), {unrepresentable:'any'});
  return z.union([...visible,legacy]).meta({anyOf});
}
