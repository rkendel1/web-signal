/**
 * The classification workload, identical wherever it runs: reads the held-out threads as JSON on stdin, assesses
 * every item with Signal's engine and policy, and prints timings and decisions as JSON. Bundled to one file
 * (workload.mjs) so it runs unchanged on the host's Node and inside an Unkernel guest's Node.
 */
import { heuristicEngine } from "../../shared/analysis/heuristic.ts";
import { decide } from "../../shared/analysis/policy.ts";
import { DEFAULT_PREFERENCES } from "../../shared/settings/schema.ts";

const chunks: Buffer[] = [];
for await (const c of process.stdin) chunks.push(c as Buffer);
const data = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { threads: Array<{ id: string; platform: string; title: string; body: string; items: Array<{ id: string; text: string }> }> };
const items = data.threads.flatMap((t) => t.items.map((i) => ({ id: i.id, platform: t.platform, kind: "comment" as const, text: i.text, threadId: t.id, context: { title: t.title, body: t.body } })));

const engine = heuristicEngine();
const t0 = performance.now();
const first = await engine.openSession().assess(items);
const coldMs = performance.now() - t0;
const passes = 50;
const t1 = performance.now();
for (let p = 0; p < passes; p++) await engine.openSession().assess(items);
const warmMicros = ((performance.now() - t1) / (passes * items.length)) * 1000;
const decisions = Object.fromEntries(first.map((a, i) => [a.itemId, decide(items[i]!, a, DEFAULT_PREFERENCES).classification]));
console.log(JSON.stringify({ items: items.length, coldMs: Math.round(coldMs * 10) / 10, warmMicrosPerItem: Math.round(warmMicros), decisions }));
