/**
 * Evaluates the analysis engine and policy against a labeled set.
 *
 *   node eval/run.ts                 # the dev set
 *   node eval/run.ts --set test      # the held-out set
 *   node eval/run.ts --set test --verbose --json out.json
 *
 * "Hidden" (collapsed or removed) is what a person would not see without clicking. A false positive is a gold "keep" item collapsed;
 * a gold "review" item collapsed is counted separately (debatable, not harmful).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { heuristicEngine } from "../shared/analysis/heuristic.ts";
import { decide, type Classification } from "../shared/analysis/policy.ts";
import type { Assessment, ContentItem } from "../shared/analysis/types.ts";
import { DEFAULT_PREFERENCES, INTENSITIES, type Intensity } from "../shared/settings/schema.ts";

interface GoldItem { id: string; label: Classification; tags: string[]; text: string }
interface GoldThread { id: string; platform: string; title: string; body: string; items: GoldItem[] }

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const set = flag("set") ?? "dev";
const verbose = args.includes("--verbose");
const here = dirname(fileURLToPath(import.meta.url));
/** Out of view until clicked: collapsed behind a note, or removed from the layout. */
const hidden = (r: { d: { action: string } }): boolean => r.d.action === "collapse" || r.d.action === "remove";
const data = JSON.parse(readFileSync(join(here, `${set}.json`), "utf8")) as { threads: GoldThread[] };

const items: Array<{ item: ContentItem; gold: GoldItem }> = data.threads.flatMap((t) =>
  t.items.map((g) => ({ gold: g, item: { id: g.id, platform: t.platform, kind: "comment" as const, text: g.text, threadId: t.id, context: { title: t.title, body: t.body } } })),
);

const engine = heuristicEngine();
const session = engine.openSession();
const assessments: Assessment[] = [];
for (const t of data.threads) assessments.push(...(await session.assess(items.filter((x) => x.item.threadId === t.id).map((x) => x.item))));
const byId = new Map(assessments.map((a) => [a.itemId, a]));

const pct = (n: number, d: number): string => (d ? `${((100 * n) / d).toFixed(1)}%` : "n/a");
const report: Record<string, unknown> = { set, items: items.length, engine: `${engine.id}@${engine.version}`, intensities: {} };
console.log(`\nSignal evaluation: ${set} set, ${items.length} items, ${engine.id}@${engine.version}`);
const golds = { keep: items.filter((x) => x.gold.label === "keep").length, review: items.filter((x) => x.gold.label === "review").length, filter: items.filter((x) => x.gold.label === "filter").length };
console.log(`gold labels: keep ${golds.keep}, review ${golds.review}, filter ${golds.filter}\n`);

for (const intensity of INTENSITIES as Intensity[]) {
  const prefs = { ...DEFAULT_PREFERENCES, intensity };
  const rows = items.map((x) => ({ ...x, a: byId.get(x.item.id)!, d: decide(x.item, byId.get(x.item.id)!, prefs, intensity) }));
  const collapsed = rows.filter(hidden);
  const removed = rows.filter((r) => r.d.action === "remove");
  const tp = collapsed.filter((r) => r.gold.label === "filter").length;
  const fpKeep = collapsed.filter((r) => r.gold.label === "keep");
  const fpReview = collapsed.filter((r) => r.gold.label === "review");
  const dimmedKeep = rows.filter((r) => r.d.action === "dim" && r.gold.label === "keep");
  const confusion: Record<string, Record<string, number>> = {};
  for (const r of rows) {
    confusion[r.gold.label] ??= { keep: 0, review: 0, filter: 0 };
    confusion[r.gold.label]![r.d.classification]!++;
  }
  const exact = rows.filter((r) => r.d.classification === r.gold.label).length;
  console.log(`── ${intensity} ──`);
  console.log(`  hidden ${collapsed.length} (${removed.length} removed, ${collapsed.length - removed.length} collapsed): precision ${pct(tp, collapsed.length)}, recall ${pct(tp, golds.filter)} of gold filter`);
  console.log(`  false positives: ${fpKeep.length} useful items hidden (${pct(fpKeep.length, golds.keep)} of gold keep); ${fpReview.length} "review" items hidden; ${dimmedKeep.length} useful items dimmed`);
  console.log(`  3-class agreement ${pct(exact, rows.length)}; confusion (gold → predicted): ${JSON.stringify(confusion)}`);
  for (const r of fpKeep) console.log(`    ✗ FP ${r.gold.id} [${r.gold.tags.join(",")}] ${r.d.summary} :: ${r.gold.text.slice(0, 90).replace(/\n/g, " ")}`);
  const missed = rows.filter((r) => r.gold.label === "filter" && !hidden(r));
  if (verbose || intensity === "gentle") for (const r of missed) console.log(`    · missed ${r.gold.id} [${r.gold.tags.join(",")}] → ${r.d.classification}/${r.d.action} v=${r.a.value} n=${r.a.noise} c=${r.a.confidence} :: ${r.gold.text.slice(0, 80).replace(/\n/g, " ")}`);
  if (verbose) for (const r of rows.filter((r) => r.d.classification !== r.gold.label && r.gold.label !== "filter")) console.log(`    ~ ${r.gold.id} gold ${r.gold.label} → ${r.d.classification} v=${r.a.value} n=${r.a.noise} :: ${r.gold.text.slice(0, 70).replace(/\n/g, " ")}`);
  (report.intensities as Record<string, unknown>)[intensity] = {
    collapsed: collapsed.length, removed: removed.length, precision: tp / (collapsed.length || 1), recall: tp / golds.filter,
    falsePositiveUseful: fpKeep.map((r) => r.gold.id), collapsedReview: fpReview.map((r) => r.gold.id), dimmedUseful: dimmedKeep.map((r) => r.gold.id),
    missedFilter: missed.map((r) => r.gold.id), agreement: exact / rows.length, confusion,
  };
}

// Per-tag view at the default intensity: how each kind of content fares.
const tags = [...new Set(items.flatMap((x) => x.gold.tags))].sort();
console.log(`\n── by tag (gentle) ──`);
const tagRows: Record<string, string> = {};
for (const tag of tags) {
  const rows = items.filter((x) => x.gold.tags.includes(tag)).map((x) => ({ gold: x.gold, d: decide(x.item, byId.get(x.item.id)!, DEFAULT_PREFERENCES) }));
  const right = rows.filter((r) => (r.gold.label === "filter" ? hidden(r) : r.gold.label === "keep" ? r.d.action === "show" : !hidden(r) || true)).length;
  tagRows[tag] = `${right}/${rows.length}`;
}
console.log("  " + Object.entries(tagRows).map(([k, v]) => `${k} ${v}`).join(" · "));

// Latency: the whole set, many times, in one session per pass (repetition index included).
const passes = 200;
const t0 = performance.now();
for (let i = 0; i < passes; i++) {
  const s = engine.openSession();
  for (const t of data.threads) await s.assess(items.filter((x) => x.item.threadId === t.id).map((x) => x.item));
}
const perItem = (performance.now() - t0) / (passes * items.length);
console.log(`\nlatency: ${(perItem * 1000).toFixed(1)} µs per item (mean over ${passes * items.length} assessments, Node ${process.version})`);
report.latencyMicros = perItem * 1000;
report.byTag = tagRows;

const out = flag("json");
if (out) writeFileSync(out, JSON.stringify(report, null, 2));
