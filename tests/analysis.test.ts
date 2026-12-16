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
  assert.deepEqual(index.check(item("b", "love this song ❤️❤️")), { of: "a", similarity: 1, kind: "copy" });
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
  const off = await heuristicEngine({ mutedRules: new Set(["bait.whos-watching", "bait.like-if", "ritual.year"]) }).openSession().assess([item("w", text)]);
  assert.ok(on[0]!.scores.manipulation > 0.8);
  assert.ok(off[0]!.scores.manipulation < on[0]!.scores.manipulation);
  assert.equal(classify(on[0]!, { categories: { ...DEFAULT_PREFERENCES.categories, bait: false, repetitive: false, generic: false } }), "review");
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

test("categories are independent: switching one off leaves the others filtering", () => {
  const promo = assessItem(item("p", "Check out my cover of this song on my channel!! Would mean the world if you subscribed 🙏🙏🙏"), null);
  const praise = assessItem(item("g", "Great video! 🔥"), null);
  const noPromo = { categories: { ...DEFAULT_PREFERENCES.categories, promotional: false } };
  assert.notEqual(classify(promo, noPromo), "filter", "promotion off: the self-promo is not filtered");
  assert.equal(classify(praise, noPromo), "filter", "…while generic praise still is");
  assert.equal(decide(item("p", "x"), promo, DEFAULT_PREFERENCES).category, "promotional");
  assert.equal(decide(item("g", "x"), praise, DEFAULT_PREFERENCES).category, "generic");
});

test("comment-section rituals: check-ins are repetitive noise; a real date or duration in a real comment is not", () => {
  for (const text of ["I got recommended this at 15 Oktober 2026", "21 years later", "Who's here on Monday July 20 2026", "@someone  hi after 13 days"]) {
    const d = decide(item(text, text), assessItem(item(text, text), null), DEFAULT_PREFERENCES);
    assert.notEqual(d.action, "show", text);
    assert.equal(d.category, "repetitive", text);
  }
  for (const text of ["My neighbour is 84 and every Sunday she leaves a note on my door with the crossword clue she's stuck on.", "Second the ripgrep suggestion. `rg -z` also searches gzipped logs directly.", "I'm 47 years old and wondering where to start with Python; this course was exactly right."]) {
    assert.equal(decide(item(text, text), assessItem(item(text, text), null), DEFAULT_PREFERENCES).action, "show", text);
  }
});

test("a leading reply mention is not content: '@name Nice' is a one-word reaction", () => {
  const d = decide(item("m", "x"), assessItem(item("m", "@odditoddi6878 Nice"), null), DEFAULT_PREFERENCES);
  assert.equal(d.category, "generic");
  assert.notEqual(d.action, "show");
});

test("templates: the third comment opening with the same five words is flagged, the first two are not", () => {
  const index = new DuplicateIndex();
  const t = (id: string, text: string) => index.check(item(id, text));
  assert.equal(t("a", "The way you present is clear and easy to follow I really appreciate the effort."), null);
  assert.equal(t("b", "The way you present is worth sharing This deserves recognition."), null);
  assert.equal(t("c", "The way you present is well made I will definitely recommend this.")?.kind, "template");
});

test("remove is reserved for confident noise of a removable kind; generic praise is collapsed, unsure items dimmed", () => {
  const spam = assessItem(item("s", "I made $12,000 last month trading crypto thanks to Mrs. Linda Carter, she's on Telegram +1 555 0100 200"), null);
  assert.equal(spam.confidence, "high");
  assert.equal(decide(item("s", "x"), spam, DEFAULT_PREFERENCES).action, "remove");
  assert.equal(decide(item("g", "x"), assessItem(item("g", "Great video! 🔥"), null), DEFAULT_PREFERENCES).action, "collapse");
  assert.equal(decide(item("q", "x"), assessItem(item("q", "Quién lo ve en 2026? 👇👇"), null), DEFAULT_PREFERENCES).action, "dim");
});

test("low substance is off by default; switched on, it filters a bare short reply", () => {
  const a = assessItem(item("h", "JIJIERF"), null);
  assert.equal(classify(a, DEFAULT_PREFERENCES), "review");
  const on = { ...DEFAULT_PREFERENCES, categories: { ...DEFAULT_PREFERENCES.categories, lowSubstance: true } };
  assert.equal(classify(a, on), "filter");
  assert.equal(decide(item("h", "x"), a, on).action, "dim", "and, unsure, it is only dimmed at the default intensity");
});
