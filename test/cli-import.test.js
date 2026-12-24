import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseCsv, readTable, normalizeHeader, CsvError } from '../cli/adapters/csv.js';
import { resolveMapping, toImportRow, readFlag, SUPPLIER_NAMES } from '../cli/adapters/suppliers.js';
import { readImport, parseMap } from '../cli/import.js';
import { main } from '../cli/main.js';

async function file(t, name, contents) {
  const dir = await mkdtemp(join(tmpdir(), 'linktrail-import-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, name);
  await writeFile(path, contents, 'utf8');
  return path;
}

test('the reader handles what spreadsheets actually write', () => {
  // Each of these fails SILENTLY in a naive split(","): a mishandled quoted field does not
  // throw, it shifts every column right and imports nonsense.
  const rows = parseCsv('﻿a,b,c\r\n1,"two, with comma",3\r\n"line\nbreak","say ""hi""",6\r\n');
  assert.deepEqual(rows[0], ['a', 'b', 'c'], 'the BOM is not part of the first column name');
  assert.deepEqual(rows[1], ['1', 'two, with comma', '3']);
  assert.deepEqual(rows[2], ['line\nbreak', 'say "hi"', '6']);
  assert.throws(() => parseCsv('a,b\n"unterminated'), error => error instanceof CsvError);
  assert.equal(normalizeHeader('Referring page URL'), normalizeHeader('referring_page_url'));
});

test('duplicate headings stop the file before its cells are keyed by name', () => {
  for (const [header, positions] of [
    ['source_url,source_url,target_url', '1 and 2'],
    ['source_url,target_url," Source / URL "', '1 and 3'],
    ['source_url,target_url,private note,Private_Note', '3 and 4'],
  ]) {
    assert.throws(() => readTable('\uFEFF\r\n' + header + '\r\nnot,a,row\r\n'), error =>
      error instanceof CsvError && error.line === 2 && error.message.includes('Columns ' + positions)
        && !/private|not,a,row/i.test(error.message));
  }
  const table = readTable('source_url,,target_url,\nx,,y,');
  assert.deepEqual(table.records[0].values, {source_url: 'x', target_url: 'y'});
});

test('neither destination wins by column order, explicit mapping or supplier detection', async t => {
  const a = 'https://a.example.org/plan', b = 'https://b.example.org/plan';
  const path = await file(t, 'disputed.csv', '');
  const target = 'b.example.org';
  for (const name of ['target_url', ' target_url ', 'Target URL', 'TARGET-URL']) {
    for (const pair of [[a, b], [b, a]]) {
      const original = `source_url,target_url,"${name}"\r\nhttps://editor.example.net/post,${pair.join(',')}\r\n`;
      await writeFile(path, original);
      const output = [], errors = [];
      const code = await main(['import', path, '--target', target, '--map', 'source=source_url,target=target_url', '--json'],
        { cwd: dirname(path), env: {}, out: line => output.push(line), err: line => errors.push(line) });
      assert.equal(code, 2);
      assert.deepEqual(output, []);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /^line 1: Columns 2 and 3 .*corrected export/);
      assert.deepEqual(await readImport(path, { supplier: 'semrush', target }), { error: errors[0] });
      assert.equal(await readFile(path, 'utf8'), original);
    }
  }
  assert.deepEqual(await readdir(dirname(path)), ['disputed.csv']);
});

test('a short row is reported, not padded', async () => {
  const table = readTable('a,b,c\n1,2,3\n4,5\n\n6,7,8\n');
  assert.equal(table.records.length, 3);
  assert.equal(table.records[1].error, '2 value(s) for 3 column(s)');
  // Padding hides a wrong delimiter until the numbers are wrong, and by then the file is gone.
  assert.ok(table.records[0].values);
  assert.ok(table.records[2].values, 'a blank line is skipped, a short line is not');
});

test('an Ahrefs export maps, and every unclaimed column travels as a supplier metric', async t => {
  const path = await file(t, 'ahrefs.csv',
    'Referring page URL,Target URL,Anchor,Nofollow,First seen,Last seen,Domain rating,Traffic\n'
    + 'https://publisher.example.com/resources,https://example.com/guide,probate checklist,false,2026-03-14,2026-09-01,62,"1,200"\n');
  const result = await readImport(path, { supplier: 'ahrefs', target: 'example.com' });
  assert.equal(result.counts.accepted, 1);
  assert.equal(result.mapping.source, 'Referring page URL');
  const candidate = result.accepted[0];
  assert.equal(candidate.provider, 'imported');
  assert.equal(candidate.provider_metrics.imported.supplier, 'ahrefs');
  // A column we did not map is not noise: it is the supplier's own metric, kept under the name
  // their tool gave it and on their own scale.
  assert.deepEqual(candidate.provider_metrics.imported.supplier_metrics, { 'Domain rating': 62, Traffic: 1200 });
  assert.equal(candidate.dofollow, true);
  assert.equal(candidate.provider_first_seen, '2026-03-14T00:00:00.000Z');
  assert.deepEqual(result.unclaimed, ['Domain rating', 'Traffic']);
});

test('a renamed column is one flag away, not one release away', async t => {
  const path = await file(t, 'renamed.csv',
    'Linking page (new name),Points to,Anchor text\nhttps://p.example.com/a,https://example.com/g,guide\n');
  const failed = await readImport(path, { supplier: 'ahrefs', target: 'example.com' });
  // The message has to carry the header row and the exact flag, because the person reading it
  // is looking at a file whose columns we guessed wrong. With --target supplied, only the
  // SOURCE column is missing — the target is named, so saying "and target" would send the
  // reader looking for a flag they do not need.
  assert.match(failed.error, /could not find the source column/u);
  assert.match(failed.error, /Linking page \(new name\)/u);
  assert.match(failed.error, /--map source=<column>,target=<column>/u);
  // Without a target supplied out-of-band, both columns are still required and both are named.
  const failedNoTarget = await readImport(path, { supplier: 'ahrefs' });
  assert.match(failedNoTarget.error, /could not find the source and target column/u);

  const fixed = await readImport(path, {
    supplier: 'ahrefs', target: 'example.com',
    map: parseMap('source=Linking page (new name),target=Points to,anchor=Anchor text'),
  });
  assert.equal(fixed.counts.accepted, 1);
  assert.equal(fixed.accepted[0].anchor, 'guide');
});

test('a file about one target imports when the operator names that target, and is refused otherwise', async t => {
  // The curated-list shape (a bought master list, a project registry): every row is a place to
  // TRY for a link and the whole file is about one site. T06 settled the semantics — a missing
  // target column is a SCOPE question the operator answers with --target, never an assumption.
  const path = await file(t, 'curated.csv',
    'url,dr,link_type,source\nhttp://blogger.com/,95.0,dofollow,sneakies-connorshowler-2025-03\n');
  const refused = await readImport(path, { supplier: 'csv' });
  assert.match(refused.error, /could not find the source and target column/u);

  const named = await readImport(path, { supplier: 'csv', map: parseMap('source=url'), target: 'settledestate.com' });
  assert.equal(named.counts.accepted, 1);
  assert.equal(named.accepted[0].target_url, 'https://settledestate.com/');
  // The seller's own columns stay the seller's: DR and rel ride as metrics, and the row's own
  // source label travels in provenance rather than being flattened away.
  assert.equal(named.accepted[0].dofollow, null);
  assert.equal(named.accepted[0].rel, null);
  assert.equal(named.accepted[0].provider_metrics.imported.supplier_metrics.dr, 95);
  assert.equal(named.accepted[0].provider_metrics.imported.supplier_metrics.source, 'sneakies-connorshowler-2025-03');
});

test('an aggregate export is refused rather than turned into invented URLs', async t => {
  const path = await file(t, 'gsc.csv', 'Site,Incoming links,Linking pages\nexample.org,412,88\n');
  const result = await readImport(path, { supplier: 'google_search_console', target: 'example.com' });
  // A row that is a count per site is not a placement. Inventing a source page URL for it would
  // create a link we then check, fail to find, and report to the customer as lost.
  assert.match(result.error, /count per site, not a list of pages/u);
});

test('GSC Latest links source headers use the selected target without a manual mapping', async t => {
  const source = 'https://publisher.example.com/article';
  const now = '2026-10-07T12:00:00.000Z';
  const options = { supplier: 'google_search_console', target: 'example.com', now };
  const canonical = await file(t, 'linking-page.csv',
    `Linking page,Last crawled\n${source},2026-10-01\n`);
  const expected = await readImport(canonical, options);
  for (const header of ['Links', 'Source URL']) {
    const path = await file(t, `${normalizeHeader(header)}.csv`,
      `${header},Last crawled\n${source},2026-10-01\n`);
    const result = await readImport(path, options);
    assert.equal(result.error, undefined);
    assert.deepEqual(result.counts, { read: 1, accepted: 1, rejected: 0, duplicates: 0 });
    assert.equal(result.mapping.source, header);
    assert.equal(result.mapping.target, undefined, 'the selected domain supplies scope, not an invented exact page');
    assert.equal(result.mapping.last_seen, 'Last crawled');
    assert.deepEqual(result.accepted, expected.accepted, 'the export header does not change placement identity or supplier provenance');
    assert.equal(result.accepted[0].target_url, 'https://example.com/');
    assert.equal(result.accepted[0].provider_metrics.imported.target_basis, 'user_supplied_target_expectation');
    assert.equal(result.accepted[0].provider_last_seen, '2026-10-01T00:00:00.000Z');
    assert.equal(result.accepted[0].verification_status, 'not_checked');
    const refused = await readImport(path, { supplier: 'google_search_console' });
    assert.match(refused.error, /could not find the target column/u);
  }
});

test('GSC source-only aliases preserve explicit destinations and leave generic provenance to the caller', async t => {
  const path = await file(t, 'gsc-source-url.csv',
    'Source URL,Target page,Last crawled date\nhttps://publisher.example.com/article,https://example.com/guide,2026-10-01\n');
  const result = await readImport(path, { supplier: 'google_search_console', target: 'example.com' });
  assert.equal(result.error, undefined);
  assert.equal(result.accepted[0].target_url, 'https://example.com/guide');
  assert.equal(result.accepted[0].provider_last_seen, '2026-10-01T00:00:00.000Z');
  assert.equal(result.accepted[0].provider_metrics.imported.supplier, 'google_search_console');
  assert.equal(result.accepted[0].provider_metrics.imported.supplier_metrics, null,
    'an explicit supplier destination is not relabeled as a user-supplied expectation');
  const generic = await readImport(path, { target: 'example.com' });
  assert.match(generic.error, /could not find the source column/u);
  for (const contents of [
    'Links,Site,Incoming links\nhttps://publisher.example.com/article,publisher.example.com,12\n',
    'Source URL,Top linked pages,Incoming links\nhttps://publisher.example.com/article,https://example.com/,12\n',
  ]) {
    const aggregate = await file(t, `aggregate-${contents.startsWith('Links') ? 'site' : 'target'}.csv`, contents);
    const refused = await readImport(aggregate, { supplier: 'google_search_console', target: 'example.com' });
    assert.match(refused.error, /count per (site|page)/u, 'a recognized source header never bypasses aggregate-export refusal');
  }
});

test('only source-only GSC rows with a supplied target receive destination expectation provenance', async t => {
  const source = 'https://publisher.example.com/article';
  const path = await file(t, 'source-only.csv', `Linking page,Traffic\n${source},42\n`);
  for (const options of [
    { target: 'example.com' },
    { target: 'example.com', includeSubdomains: false },
    { target: 'https://example.com/guide', targetKind: 'exact_url' },
  ]) {
    const result = await readImport(path, { supplier: 'google_search_console', ...options });
    assert.deepEqual(result.counts, { read: 1, accepted: 1, rejected: 0, duplicates: 0 });
    assert.deepEqual(result.accepted[0].provider_metrics.imported.supplier_metrics, { Traffic: 42 });
    assert.equal(result.rows[0].target_basis, 'user_supplied_target_expectation');
    assert.equal(result.accepted[0].provider_metrics.imported.target_basis, 'user_supplied_target_expectation');
    assert.equal(result.accepted[0].target_url, options.targetKind === 'exact_url'
      ? options.target : 'https://example.com/');
    assert.equal(result.accepted[0].verification_status, 'not_checked');
  }
  for (const supplier of ['ahrefs', 'csv']) {
    const result = await readImport(path, { supplier, map: { source: 'Linking page' }, target: 'example.com' });
    assert.equal(result.counts.accepted, 1);
    assert.deepEqual(result.accepted[0].provider_metrics.imported.supplier_metrics, { Traffic: 42 },
      `${supplier} retains its existing source-only provenance`);
    assert.equal(result.rows[0].target_basis, undefined);
    assert.equal(result.accepted[0].provider_metrics.imported.target_basis, undefined);
  }
  const explicit = await file(t, 'explicit-root.csv',
    `Linking page,Target page,Traffic\n${source},https://example.com/,42\n`);
  const result = await readImport(explicit, { supplier: 'google_search_console', target: 'example.com' });
  assert.equal(result.counts.accepted, 1);
  assert.deepEqual(result.accepted[0].provider_metrics.imported.supplier_metrics, { Traffic: 42 },
    'even a root destination and supplier metrics remain untouched');
  assert.equal(result.rows[0].target_basis, undefined);
  assert.equal(result.accepted[0].provider_metrics.imported.target_basis, undefined);
  const emptyDestination = await file(t, 'empty-destination.csv', `Linking page,Target page\n${source},\n`);
  const rejected = await readImport(emptyDestination, { supplier: 'google_search_console', target: 'example.com' });
  assert.deepEqual(rejected.counts, { read: 1, accepted: 0, rejected: 1, duplicates: 0 });
  assert.match(rejected.rejected[0].reason, /target_url: empty/u);
  assert.equal(rejected.rows[0].supplier_metrics, null,
    'an empty explicit destination does not become a fallback expectation');
});

test('explicit GSC root destinations keep typed provenance separate from arbitrary supplier metrics', async t => {
  const contents = 'Linking page,Target page,agentlinkops_destination_basis,target_basis\n'
    + 'https://publisher.example.com/article,https://example.com/,user_supplied_target_expectation,user_supplied_target_expectation\n';
  const supplierMetrics = {
    agentlinkops_destination_basis: 'user_supplied_target_expectation', target_basis: 'user_supplied_target_expectation',
  };
  const path = await file(t, 'gsc-explicit-root-supplier-metrics.csv', contents);
  for (const options of [
    { target: 'example.com' },
    { target: 'https://example.com/', targetKind: 'exact_url' },
  ]) {
    const result = await readImport(path, { supplier: 'google_search_console', ...options });
    assert.equal(result.counts.accepted, 1);
    assert.equal(result.accepted[0].target_url, 'https://example.com/');
    assert.deepEqual(result.accepted[0].provider_metrics.imported.supplier_metrics, supplierMetrics);
    assert.equal(result.rows[0].target_basis, undefined);
    assert.equal(result.accepted[0].provider_metrics.imported.target_basis, undefined,
      'supplier text cannot request broader verification scope');
  }
  assert.equal(await readFile(path, 'utf8'), contents, 'preview leaves the original supplier file unchanged');
  for (const supplier of ['csv', 'ahrefs']) {
    const result = await readImport(path, {
      supplier, target: 'example.com', map: { source: 'Linking page', target: 'Target page' },
    });
    assert.equal(result.counts.accepted, 1);
    assert.deepEqual(result.accepted[0].provider_metrics.imported.supplier_metrics, supplierMetrics,
      `${supplier} retains the supplier's metric without GSC provenance semantics`);
  }
});

test('typed GSC target provenance preserves all 32 supplier metric slots and the existing wide-export cap', async t => {
  const source = 'https://publisher.example.com/article';
  const metricColumns = [...Array.from({ length: 31 }, (_, index) => `metric_${index}`), 'agentlinkops_destination_basis'];
  const metricValues = [...Array.from({ length: 31 }, (_, index) => String(index)), 'supplier_observed_destination'];
  const expectedMetrics = {
    ...Object.fromEntries(metricColumns.slice(0, 31).map((name, index) => [name, index])),
    agentlinkops_destination_basis: 'supplier_observed_destination',
  };
  const bounded = await file(t, 'gsc-32-metrics.csv',
    `Links,${metricColumns.join(',')}\n${source},${metricValues.join(',')}\n`);
  const result = await readImport(bounded, { supplier: 'google_search_console', target: 'example.com' });
  assert.equal(result.counts.accepted, 1);
  const metrics = result.accepted[0].provider_metrics.imported.supplier_metrics;
  assert.equal(Object.keys(metrics).length, 32);
  assert.deepEqual(metrics, expectedMetrics, 'typed destination provenance never displaces a supplier metric');
  assert.equal(result.accepted[0].provider_metrics.imported.target_basis, 'user_supplied_target_expectation');

  const wideContents = `Links,${metricColumns.join(',')},extra_metric\n${source},${metricValues.join(',')},999\n`;
  const wide = await file(t, 'gsc-33-metrics.csv', wideContents);
  const capped = await readImport(wide, { supplier: 'google_search_console', target: 'example.com' });
  assert.equal(capped.counts.accepted, 1);
  assert.deepEqual(capped.accepted[0].provider_metrics.imported.supplier_metrics, expectedMetrics);
  assert.equal(capped.accepted[0].provider_metrics.imported.target_basis, 'user_supplied_target_expectation');
  assert.equal(await readFile(wide, 'utf8'), wideContents);

  const explicit = await file(t, 'explicit-32-metrics.csv',
    `Links,Target page,${metricColumns.join(',')}\n${source},https://example.com/guide,${metricValues.join(',')}\n`);
  const unchanged = await readImport(explicit, { supplier: 'google_search_console', target: 'example.com' });
  assert.equal(unchanged.counts.accepted, 1);
  assert.deepEqual(unchanged.accepted[0].provider_metrics.imported.supplier_metrics, expectedMetrics);
  assert.equal(unchanged.rows[0].target_basis, undefined);
  assert.equal(unchanged.accepted[0].provider_metrics.imported.target_basis, undefined);
});

test('a nofollow column becomes rel, and a column we cannot read asserts nothing', () => {
  const header = ['Source', 'Target', 'Nofollow'];
  const { mapping, unclaimed } = resolveMapping(header, { supplier: 'csv', overrides: { source: 'Source', target: 'Target', nofollow: 'Nofollow' } });
  assert.deepEqual(unclaimed, []);
  assert.deepEqual(toImportRow({ Source: 'a', Target: 'b', Nofollow: 'true' }, mapping, unclaimed).rel, ['nofollow']);
  assert.equal(toImportRow({ Source: 'a', Target: 'b', Nofollow: 'yes' }, mapping, unclaimed).dofollow, false);
  assert.equal(toImportRow({ Source: 'a', Target: 'b', Nofollow: 'no' }, mapping, unclaimed).dofollow, true);
  // "followed" is the value a reader trusts, so a column we did not understand must not assert it.
  assert.equal(toImportRow({ Source: 'a', Target: 'b', Nofollow: 'maybe?' }, mapping, unclaimed).dofollow, undefined);
  assert.equal(readFlag('sponsored'), undefined);
});

test('rejections carry the FILE line number a customer can open to', async t => {
  const path = await file(t, 'mixed.csv',
    'Source url,Target url,First seen\n'
    + 'https://a.example.com/1,https://example.com/g,2026-01-01\n'
    + 'not-a-url,https://example.com/g,2026-01-01\n'
    + 'https://c.example.com/3,https://example.com/g,last tuesday\n'
    + 'https://d.example.com/4,https://someone-else.com/x,2026-01-01\n'
    + 'https://e.example.com/5\n');
  const result = await readImport(path, { supplier: 'semrush', target: 'example.com' });
  assert.equal(result.counts.accepted, 1);
  assert.deepEqual(result.rejected.map(entry => entry.row), [3, 4, 5, 6], 'line numbers, not array indexes');
  assert.match(result.rejected.at(-1).reason, /1 value\(s\) for 3 column\(s\)/u);
  // Every row is accounted for: nothing is dropped between reading the file and building rows.
  assert.equal(result.counts.accepted + result.counts.rejected + result.counts.duplicates, result.counts.read);
});

test('every named supplier resolves its own export', async t => {
  const shapes = {
    ahrefs: 'Referring page URL,Target URL\n',
    semrush: 'Source url,Target url\n',
    majestic: 'Source URL,Target URL,Anchor Text\n',
    moz: 'Source Page,Target Page\n',
    backlink_index: 'url_from,url_to\n',
    linkody: 'URL,Link\n',
    bing_webmaster_tools: 'Source URL,Target URL,Anchor text\n',
    google_search_console: 'Linking page,Target page\n',
  };
  for (const [supplier, header] of Object.entries(shapes)) {
    // The data row is built from the header width, because a short row is an error here and
    // that is the point of the previous test rather than a trap for this one.
    const columns = header.trim().split(',').length;
    const cells = ['https://p.example.com/a', 'https://example.com/g', ...Array.from({ length: columns - 2 }, () => 'x')];
    const path = await file(t, `${supplier}.csv`, `${header}${cells.join(',')}\n`);
    const result = await readImport(path, { supplier, target: 'example.com' });
    assert.equal(result.error, undefined, `${supplier}: ${result.error}`);
    assert.equal(result.counts.accepted, 1, supplier);
    assert.equal(result.accepted[0].provider_metrics.imported.supplier, supplier);
  }
  assert.equal(SUPPLIER_NAMES.length, Object.keys(shapes).length + 1, 'generic CSV is the one without a fixture shape');
});

test('the supplier export date and our read date stay separate', async t => {
  const path = await file(t, 'dated.csv', 'url_from,url_to\nhttps://p.example.com/a,https://example.com/g\n');
  const result = await readImport(path, {
    supplier: 'dataforseo', target: 'example.com',
    supplierGeneratedAt: '2024-02-02T00:00:00.000Z', now: '2026-09-11T06:00:00.000Z',
  });
  const metrics = result.accepted[0].provider_metrics.imported;
  assert.equal(metrics.supplier_generated_at, '2024-02-02T00:00:00.000Z');
  assert.equal(result.accepted[0].provider_retrieved_at, '2026-09-11T06:00:00.000Z');
});

test('import previews and never writes', async t => {
  const path = await file(t, 'preview.csv', 'url_from,url_to\nhttps://p.example.com/a,https://example.com/g\n');
  const result = await readImport(path, { supplier: 'dataforseo', target: 'example.com' });
  // A preview that wrote files would make a dry run indistinguishable from a real one.
  assert.ok(result.accepted.length);
  assert.equal(result.written, undefined);
});

test('the JSON preview carries counts and reasons even when every row is rejected', async t => {
  // DP-0060-T08a: a domain-only shortlist printed "" under --json, with no counts, so an agent
  // could not tell an empty file from a wrong mapping. The JSON preview now matches the text one.
  const path = await file(t, 'domains.csv', 'rank,source_domain\n1,publisher.example.org\n2,other.example.net\n');
  const lines = [];
  const code = await main(['import', path, '--target', 'example.com', '--map', 'source=source_domain', '--json'],
    { cwd: dirname(path), env: {}, out: line => lines.push(line), err: () => {} });
  assert.equal(code, 0);
  assert.equal(lines.length, 1, 'one JSON document on stdout');
  const preview = JSON.parse(lines[0]);
  assert.equal(preview.preview, true);
  assert.equal(preview.written, false);
  assert.deepEqual(preview.counts, { read: 2, accepted: 0, rejected: 2, duplicates: 0 });
  assert.deepEqual(preview.reasons, [{ reason: 'source_url: invalid_url', count: 2, example_row: 2 }]);
  assert.deepEqual(preview.rejected.map(entry => entry.row), [2, 3]);
  assert.deepEqual(preview.candidates, []);
  assert.deepEqual(await readdir(dirname(path)), ['domains.csv'], 'the JSON preview writes nothing either');

  const exact = await file(t, 'exact.csv', 'source_url,target_url\nhttps://publisher.example.org/resources,https://example.com/guide\n');
  const accepted = [];
  assert.equal(await main(['import', exact, '--target', 'example.com', '--map', 'source=source_url,target=target_url', '--json'],
    { cwd: dirname(exact), env: {}, out: line => accepted.push(line), err: () => {} }), 0);
  const parsed = JSON.parse(accepted[0]);
  assert.deepEqual(parsed.counts, { read: 1, accepted: 1, rejected: 0, duplicates: 0 });
  assert.equal(parsed.candidates[0].source_url, 'https://publisher.example.org/resources');
  assert.equal(parsed.candidates[0].verification_status, 'not_checked');
});

test('a large export reports duplicates across normalization slices with original file lines', async t => {
  const header = 'Source url,Target url\n';
  const placement = 'https://p.example.com/0,https://example.com/g';
  const rows = Array.from({ length: 2002 }, (_, index) =>
    `https://p.example.com/${index},https://example.com/g`);
  rows[1] = placement; // Same slice as the first occurrence.
  rows[1000] = 'https://P.EXAMPLE.COM/0,https://example.com/g'; // Normalized cross-slice duplicate.
  rows[1001] = 'https://p.example.com/0,https://example.com/other'; // A different target is distinct.
  rows[2000] = rows[1001]; // Repeat that distinct placement in the third slice.
  rows[2001] = 'not-a-url,https://example.com/g';
  // A malformed record is not sent to normalization, but still shifts every reported file line.
  const contents = `${header}https://short.example.com/\n${rows.join('\n')}\n`;
  const path = await file(t, 'large.csv', contents);
  const singlePath = await file(t, 'single.csv', `${header}${placement}\n`);
  const options = { supplier: 'semrush', target: 'example.com' };
  const single = await readImport(singlePath, options);
  const result = await readImport(path, options);

  assert.equal(result.error, undefined);
  assert.equal(result.chunks, 3);
  assert.deepEqual(result.counts, { read: 2003, accepted: 1998, rejected: 2, duplicates: 3 });
  assert.deepEqual(result.duplicates, [
    { row: 4, first_seen_on_row: 3 },
    { row: 1003, first_seen_on_row: 3 },
    { row: 2003, first_seen_on_row: 1004 },
  ]);
  assert.deepEqual(result.rejected.map(entry => entry.row), [2, 2004]);
  assert.equal(new Set(result.accepted.map(candidate => candidate.id)).size, result.counts.accepted);
  assert.equal(result.accepted[0].id, single.accepted[0].id, 'the existing single-slice identity is preserved');
  assert.ok(result.accepted.every(candidate => candidate.discovery_run_id === single.accepted[0].discovery_run_id));
  assert.ok(result.accepted.some(candidate => candidate.source_url === 'https://p.example.com/0'
    && candidate.target_url === 'https://example.com/other'));
  assert.ok(result.accepted.every(candidate => candidate.verification_status === 'not_checked'
    && candidate.verified_at === null && candidate.observation_id === null && candidate.evidence_id === null));
  assert.equal(await readFile(path, 'utf8'), contents);
  assert.deepEqual(await readdir(dirname(path)), ['large.csv'], 'preview creates no ledger or state');
});

test('supplier export times normalize once before validating rows', async t => {
  const path = await file(t, 'time.csv', 'Referring page URL,Target URL\nhttps://publisher.example.com/ref,https://example.com/guide\n');
  for (const timestamp of ['2026-12-03T12:00:00Z', '2026-12-03T12:00:00.000Z', '2026-12-03T13:00:00+01:00']) {
    const result = await readImport(path, { supplier: 'ahrefs', target: 'example.com', supplierGeneratedAt: timestamp });
    assert.equal(result.counts.accepted, 1);
    assert.equal(result.accepted[0].provider_metrics.imported.supplier_generated_at, '2026-12-03T12:00:00.000Z');
  }
  for (const timestamp of [true, 'yesterday', '2026-02-30T12:00:00Z', '2026-12-03T12:00:00+99:00', '9999-12-31T23:59:59-01:00', '0000-01-01T00:00:00+01:00']) {
    const result = await readImport(path, { supplier: 'ahrefs', target: 'example.com', supplierGeneratedAt: timestamp });
    assert.match(result.error, /--generated-at needs an ISO timestamp/);
  }
});
