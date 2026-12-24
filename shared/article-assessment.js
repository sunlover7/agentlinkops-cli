import { z } from "zod";
import { validatePublicUrl, matchesTarget } from "../src/verifier/url.js";

const label = z.string().trim().min(1).max(100).regex(/^[^\p{C}]+$/u);
const count = z.number().int().min(0).max(1_000_000_000);
const total = count.positive();
const edition = { revision: label, period: label };
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const base = z.strictObject({ label, total });
const unique = (rows) =>
  new Set(rows.map(row => row.label.normalize("NFKC").replace(/\s+/g, " ").toLowerCase())).size === rows.length;

// The response supplies observations. Neither an expression nor a result is an input.
export const calculation = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("pooled"), ...edition, event: label, unit: label,
    rows: z.array(base.extend({ count }).refine(row => row.count <= row.total)).min(2).max(24)
      .refine(rows => unique([...rows, { label: pooledSummary.combined }, { label: pooledSummary.equal }])) }),
  z.strictObject({ kind: z.literal("bases"), ...edition, event: label, count,
    rows: z.array(base).length(2).refine(unique) }),
  z.strictObject({ kind: z.literal("difference"), ...edition, unit: label, whole: total, part: count,
    wholeLabel: label, partLabel: label }),
  z.strictObject({ kind: z.literal("links"), ...edition, destinationHost: z.string().max(253)
    .refine(host => !host.startsWith("www.") && validatePublicUrl("https://" + host + "/").hostname === host),
    linksSha256: digest, pagesSha256: digest }),
  z.strictObject({ kind: z.literal("contrast"), ...edition, current: label, proposed: label }),
]).refine(p => {
  if (p.kind === "difference") return p.part <= p.whole && unique([{ label: p.wholeLabel }, { label: p.partLabel }]);
  if (p.kind === "links") return p.linksSha256 !== p.pagesSha256;
  if (p.kind === "contrast") return unique([{ label: p.current }, { label: p.proposed }]);
  return true;
});

// A consistency check on pasted text, never authentication of the source,
// the role of a number, or its unit. Files have their own digest checks.
export function missingInput(proof, evidence) {
  if (proof.kind === "links" || proof.kind === "contrast") return;
  const required = proof.kind === "difference" ? [proof.whole, proof.part]
    : proof.kind === "bases" ? [proof.count, ...proof.rows.map(row => row.total)]
    : proof.rows.flatMap(row => [row.count, row.total]);
  const counts = new Set();
  // Keep small written counts in existing quotes. Ask for digits on new reads.
  const small = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
  for (const token of evidence.matchAll(/[\p{L}\p{N}_]+(?:[.,]\d+)*/gu)) {
    const word = token[0].toLowerCase();
    const previous = evidence.charAt(token.index - 1);
    const after = evidence.slice(token.index + word.length);
    if (/[+\-−.]/u.test(previous) ||
        /^(?:\s*%|-\d|\s+(?:hundred|thousand|million|billion)\b)/iu.test(after)) continue;
    if (/^(?:\d+|\d{1,3}(?:,\d{3})+)$/u.test(word)) counts.add(Number(word.replaceAll(",", "")));
    else {
      const index = small.indexOf(word);
      if (index >= 0) counts.add(index);
    }
  }
  return required.find(value => !counts.has(value));
}

// Input labels must remain distinct from both generated answers, including on export.
export const pooledSummary = {
  combined: "Combined", equal: "Equal weight per group",
  method: "For the combined rate, divide total events by total units. For equal weights, average the unrounded group rates.",
  caution: "Combine only distinct groups with the same unit and observation period.",
};

const bare = (host) => host.replace(/^www\./, "");
export const belongs = (host, domain) =>
  bare(host) === bare(domain) || host.endsWith("." + bare(domain));
export const safeId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_.:-]{1,160}$/.test(value);

export function page(value) {
  if (typeof value !== "string" || value.length > 2048 || !/^https?:\/\/[^/]/i.test(value) ||
      /[?#\u202a-\u202e\u2066-\u2069]/u.test(value)) return null;
  const checked = validatePublicUrl(value);
  return checked.valid && checked.url && checked.url.length <= 2048 ? new URL(checked.url) : null;
}

export function articleInput(scope, asset, publisher) {
  const client = page(asset.trim());
  const article = page(publisher.trim());
  const saved = scope.prospect;
  if (!client || !(saved ? belongs(client.hostname, scope.domain) : bare(client.hostname) === bare(scope.domain)) ||
      (saved && !matchesTarget(client.href, saved.targetUrl, saved.targetScope)))
    return { error: saved ? "Choose a page that matches the saved destination." : "Use a public URL on the selected client’s site without a query or fragment." };
  // A blank field delegates discovery only when the operator has not selected a record.
  if (!saved && !publisher.trim()) return { assetUrl: client.href, publisherUrl: null };
  if (!article) return { error: "Enter the public article URL without sign-in details, a query or a fragment." };
  const a = bare(article.hostname), b = bare(scope.domain);
  if (a === b || a.endsWith("." + b) || b.endsWith("." + a))
    return { error: "Choose an article outside the client’s website." };
  if (saved && (article.origin !== saved.publisherOrigin || (saved.sourceUrl && saved.sourceUrl !== article.href)))
    return { error: "Use the saved publisher’s exact website and protocol." };
  return { assetUrl: client.href, publisherUrl: article.href };
}

// A UUIDv7 binds the creation window to the ID even after retention deletes the row.
// Keep the random variant and 74 random bits from the platform UUID.
export function newArticleReviewId(now = Date.now()) {
  const time = now.toString(16).padStart(12, "0");
  return time.slice(0, 8) + "-" + time.slice(8) + "-7" + crypto.randomUUID().slice(15);
}

export const lifetime = 24 * 60 * 60 * 1000;
const line = z.string().trim().min(1).max(600).regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/u);
const evidence = line.nullable();
export const assessment = z.strictObject({
  readAt: z.iso.datetime(), candidateUrl: z.string().max(2048).nullish(),
  decision: z.enum(["pursue", "needs_research", "skip", "no_fit"]),
  coverage: z.enum(["complete", "partial", "unavailable"]),
  existing: z.enum(["none", "related", "exact", "unknown"]),
  clientLink: z.string().max(2048).nullish(),
  section: evidence, passage: evidence, currentReference: evidence, assetEvidence: evidence,
  improvement: evidence, limitation: evidence, reason: line, next: line,
  proof: calculation.nullish(),
});

const answer = assessment.extend({ request: z.unknown() });

// Match the locally issued object exactly, including nested prospect fields.
// Property order varies between agents. Never merge the response into scope.
function same(actual, expected) {
  if (actual === expected) return true;
  if (!actual || !expected || typeof actual !== "object" || typeof expected !== "object" ||
      Array.isArray(actual) || Object.keys(actual).length !== Object.keys(expected).length) return false;
  return Object.entries(expected).every(([key, value]) =>
    Object.hasOwn(actual, key) && same(actual[key], value));
}

export function readReview(request, raw, now, lastRead = 0) {
  const invalid = "Paste the complete JSON object from this review task.";
  if (raw.length > 24000) return { error: invalid };
  let parsed;
  const fence = raw.trim().match(/^```(?:json)?\s*\n([\s\S]+?)\n```$/i);
  try { parsed = answer.safeParse(JSON.parse(fence?.[1] ?? raw)); } catch { return { error: invalid }; }
  if (!parsed.success) return { error: parsed.error.issues.some(issue => issue.path[0] === "proof")
    ? "Ask your agent to check the proof inputs against the current task. Use source counts and omit calculated answers."
    : invalid };
  const result = parsed.data;
  if (!same(result.request, request)) return { error: "This result belongs to another task. Copy the current task and try again." };
  const read = Date.parse(result.readAt), issued = Date.parse(request.issuedAt);
  if (!Number.isFinite(read) || read < Math.floor(issued / 1000) * 1000 || read > now || now - issued >= lifetime)
    return { error: "The dates don’t match this review. Start a new review with fresh evidence." };
  if (read < lastRead) return { error: "A newer result exists for this task. Check the latest evidence." };
  // Keep the issued scope immutable. Only the search task accepts a selection,
  // and its result must pass the same client and URL checks as a typed article.
  let publisherUrl = request.publisherUrl;
  if (publisherUrl === null) {
    if (request.prospect || result.candidateUrl === undefined)
      return { read, error: "Ask your agent to return the article URL in candidateUrl or null if it couldn’t read an article." };
    if (result.candidateUrl === null) {
      if (result.decision !== "needs_research" || result.coverage !== "unavailable" || result.existing !== "unknown" ||
          result.section || result.passage || result.currentReference || result.improvement || result.limitation)
        return { read, error: "Without an article, ask for a research step and leave the article details empty." };
    } else {
      const chosen = articleInput(request, request.assetUrl, result.candidateUrl);
      if ("error" in chosen || !chosen.publisherUrl)
        return { read, error: "Ask for a public article outside the client’s site without a query or fragment." };
      publisherUrl = chosen.publisherUrl;
    }
  } else if (result.candidateUrl !== undefined) {
    return { read, error: "This review already has an article. Ask your agent to check that URL and omit candidateUrl." };
  }
  if ((result.coverage === "unavailable" && result.existing !== "unknown") ||
      (result.coverage === "partial" && result.existing === "none"))
    return { read, error: "The page evidence is incomplete. Ask your agent to mark the link status as unknown." };
  if (result.decision !== "needs_research" && (result.coverage !== "complete" || result.existing === "unknown" ||
      !result.section || !result.passage || !result.currentReference || !result.assetEvidence))
    return { read, error: "More research needed. Check both pages and the article’s current reference." };
  const linked = result.existing === "exact" || result.existing === "related";
  if ((request.prospect?.priorLink || linked) &&
      result.decision !== "skip" && result.decision !== "needs_research")
    return { read, error: "Check the reported link and its current status. Ask your agent to explain why to skip or investigate." };
  const target = result.clientLink && !/[\s\\]/u.test(result.clientLink) ? page(result.clientLink) : null;
  const matchesClient = target && belongs(target.hostname, request.domain) &&
    matchesTarget(target.href, request.assetUrl, "exact") === (result.existing === "exact");
  if (linked ? !matchesClient : result.clientLink != null)
    return { read, error: "Check the client link. Ask your agent to include the destination URL on the client’s site or correct the link status." };
  if (result.decision !== "pursue" && result.proof)
    return { read, error: "Ask your agent to omit the proof object unless it recommends pursuing this article." };
  if (result.decision === "pursue") {
    if (!result.improvement || !result.limitation || !result.proof || !result.assetEvidence)
      return { read, error: "More research needed. Include a worked comparison, its source and its limits." };
    const missing = missingInput(result.proof, result.assetEvidence);
    if (missing !== undefined)
      return { read, error: `Campaigns couldn’t find a count of ${missing}. Ask your agent to check the source and include each count in digits beside the quote.` };
  }
  return { read, result: { ...result, clientLink: target?.href, publisherUrl, request } };
}
