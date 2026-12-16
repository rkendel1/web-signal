/** The engine and policy: properties that must hold whatever the evaluation numbers say. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { assessItem, DuplicateIndex, heuristicEngine } from "../shared/analysis/heuristic.ts";
import { classify, decide } from "../shared/analysis/policy.ts";
import type { ContentItem } from "../shared/analysis/types.ts";
import { DEFAULT_PREFERENCES } from "../shared/settings/schema.ts";

const item = (id: string, text: string, extra: Partial<ContentItem> = {}): ContentItem => ({ id, platform: "youtube", kind: "comment", text, threadId: "t", context: { title: "Sourdough for beginners" }, ...extra });

test("repetition: copies and near-copies are flagged against the earlier one; the first is not", () => {
  const index = new DuplicateIndex();
  assert.equal(index.check(item("a", "Love this song ❤️")), null);
  assert.deepEqual(index.check(item("b", "love this song ❤️❤️")), { of: "a", similarity: 1 });
  assert.equal(index.check(item("c", "I made $12,000 last month trading crypto thanks to Mrs. Linda Carter, she's on Telegram")), null);
  assert.equal(index.check(item("d", "I made $12,000 last month trading crypto thanks to Mrs. Linda Carter, she's on Telegram!!"))?.of, "c");
});

test("repetition: agreeing in different words is not duplication", () => {
  const index = new DuplicateIndex();
  index.check(item("a", "When the bus driver waits for you after seeing you run for it."));
  assert.equal(index.check(item("b", "Honestly a bus driver waiting for me. Happened yesterday and I thought about it all day.")), null);
  index.check(item("c", "Have you tried just using ripgrep + awk first? Might not need a tool at all."));
  assert.equal(index.check(item("d", "Second the ripgrep suggestion. `rg -z` also searches gzipped logs directly, which matters at that size.")), null);
});

test("repetition is per thread: the same words under another video are not a repeat", () => {
  const index = new DuplicateIndex();
  index.check(item("a", "Great explanation of the hydration maths"));
  assert.equal(index.check(item("b", "Great explanation of the hydration maths", { threadId: "other" })), null);
});

test("useful AI-style writing is kept: structure is not penalised when the content is specific", () => {
  const a = assessItem(item("x", "A few concrete things to check:\n\n1. Nextcloud: set 'dbpersistent' => false in config.php.\n2. Immich: DB_POOL_SIZE=5.\n3. Gitea: MAX_OPEN_CONNS = 10.\n\nWith those you should sit around 30 connections."), null);
  assert.equal(classify(a, DEFAULT_PREFERENCES), "keep");
});

test("generic praise with nothing else is filtered; with a real observation it is kept", () => {
  assert.equal(classify(assessItem(item("a", "Great video! 🔥"), null), DEFAULT_PREFERENCES), "filter");
  assert.equal(classify(assessItem(item("b", "Great video! At 4:10 the dough is at 78% hydration, which is why it spreads; 70% holds its shape."), null), DEFAULT_PREFERENCES), "keep");
});

test("a short comment with no noise is never filtered (humour, quick answers)", () => {
  for (const text of ["coffee", "nah", "my starter died again rip Gerald", "Rye makes it much more active."]) {
    assert.notEqual(classify(assessItem(item(text, text), null), DEFAULT_PREFERENCES), "filter", text);
  }
});

test("non-English text without known patterns gets low confidence and is never collapsed at the default intensity", () => {
  const a = assessItem(item("es", "Yo la hago con la patata confitada a fuego muy bajo unos 25 minutos."), null);
  assert.equal(a.language, "other");
  assert.equal(decide(item("es", "x"), a, DEFAULT_PREFERENCES).action, "show");
});

test("an unsure filter is dimmed, not collapsed, at the default intensity", () => {
  const a = assessItem(item("q", "Quién lo ve en 2026? 👇👇"), null);
  assert.equal(classify(a, DEFAULT_PREFERENCES), "filter");
  assert.equal(a.confidence, "low");
  assert.equal(decide(item("q", "x"), a, DEFAULT_PREFERENCES).action, "dim");
});

test("a muted rule no longer counts; switching a signal off in preferences stops it filtering", async () => {
  const text = "Who's still watching in 2026? 👇 Like if you are!";
  const on = await heuristicEngine().openSession().assess([item("w", text)]);
  const off = await heuristicEngine({ mutedRules: new Set(["bait.whos-watching", "bait.like-if", "bait.year"]) }).openSession().assess([item("w", text)]);
  assert.ok(on[0]!.scores.manipulation > 0.8);
  assert.ok(off[0]!.scores.manipulation < on[0]!.scores.manipulation);
  assert.equal(classify(on[0]!, { signals: { ...DEFAULT_PREFERENCES.signals, manipulation: false, generic: false } }), "review");
});

test("the person's own rules win: a kept item and an always-shown author are shown, whatever the signals", () => {
  const a = assessItem(item("f", "first"), null);
  assert.equal(decide(item("f", "first"), a, DEFAULT_PREFERENCES).action, "collapse");
  assert.equal(decide(item("f", "first"), a, { ...DEFAULT_PREFERENCES, keep: ["youtube:f"] }).source, "kept-item");
  assert.equal(decide(item("f", "first", { author: "ana" }), a, { ...DEFAULT_PREFERENCES, allowAuthors: ["youtube:ana"] }).action, "show");
});

test("explanations name the reasons, strongest first", () => {
  const a = assessItem(item("s", "Check out my cover of this song on my channel!! Would mean the world if you subscribed 🙏🙏🙏"), null);
  const d = decide(item("s", "x"), a, DEFAULT_PREFERENCES);
  assert.equal(d.reasons[0], "Self-promotion");
  assert.match(d.summary, /^Likely low-value: self-promotion/);
});
