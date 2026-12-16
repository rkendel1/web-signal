#!/usr/bin/env node
/**
 * Builds Signal's network rulesets (extension/rules/*.json) from EasyList and EasyPrivacy.
 *
 * The lists' network rules that Chrome can express are converted: server domains ("||example.com^"), URL patterns
 * ("||example.com/ads/*"), resource types, third-party and per-site ("$domain=") conditions, and exception rules
 * ("@@…"), which become allow rules above the blocks. What Chrome cannot express faithfully is left out, not
 * approximated: cosmetic (element-hiding) rules, regexes, scriptlets, popups, redirects, CSP and header rules. Signal
 * hides in-page ad elements itself, by site (shared/adapters). Top-level page loads are never blocked, so following a
 * link always works.
 *
 * Chrome counts a rule, not a domain: each rule carries up to CHUNK domains in `requestDomains`.
 *
 * EasyList and EasyPrivacy are by The EasyList authors (https://easylist.to/), dual licensed GPL-3.0-or-later and
 * CC BY-SA 3.0 or later; the generated rulesets are derived from them under the same terms.
 *
 * Usage: node scripts/build-network-rules.mjs [--from <dir with easylist.txt and easyprivacy.txt>]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const LISTS = { ads: "https://easylist.to/easylist/easylist.txt", trackers: "https://easylist.to/easylist/easyprivacy.txt" };
const out = new URL("../extension/rules/", import.meta.url).pathname;
const from = process.argv.includes("--from") ? process.argv[process.argv.indexOf("--from") + 1] : null;

const DOMAIN = /^\|\|([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)\^$/;
const TYPES = { script: "script", image: "image", stylesheet: "stylesheet", object: "object", xmlhttprequest: "xmlhttprequest", subdocument: "sub_frame", ping: "ping", media: "media", font: "font", websocket: "websocket", other: "other" };
/** Options that change only bookkeeping, not what a rule matches. */
const HARMLESS = new Set(["important", "match-case", "third-party", "~third-party", "3p", "1p", "first-party", "~first-party"]);
/** A Chrome cap well under the 30000 every extension is guaranteed, leaving room for the person's own dynamic rules. */
const BUDGET = { ads: 16000, trackers: 12000 };
const CHUNK = 5000;

async function text(name) {
  if (from) return readFileSync(join(from, `${name === "ads" ? "easylist" : "easyprivacy"}.txt`), "utf8");
  const res = await fetch(LISTS[name]);
  if (!res.ok) throw new Error(`${LISTS[name]}: HTTP ${res.status}`);
  return res.text();
}

/**
 * One filter line as a declarativeNetRequest rule, or null when Chrome cannot express it faithfully (cosmetic rules,
 * regexes, popups, redirects, CSP and the like): those are left out rather than approximated.
 */
export function parseLine(raw) {
  const line = raw.trim();
  if (!line || line.startsWith("!") || line.startsWith("[") || /#[@?$%]?#|#\+js/.test(line)) return null;
  const allow = line.startsWith("@@");
  const body = allow ? line.slice(2) : line;
  const dollar = body.lastIndexOf("$");
  const pattern = dollar >= 0 && !body.slice(dollar).includes("/") ? body.slice(0, dollar) : body;
  const options = dollar >= 0 && pattern !== body ? body.slice(dollar + 1).split(",") : [];
  if (!pattern || pattern === "*" || pattern.startsWith("/") || pattern.startsWith("||*") || /[^\x20-\x7e]/.test(pattern) || /^\|?\|?\.?[a-z0-9]{0,3}[\^*]?$/.test(pattern)) return null;
  if (pattern.length < 4) return null;
  const condition = {};
  const types = [];
  const notTypes = [];
  let important = false;
  let document = false;
  for (const option of options) {
    const [key, value] = option.split("=");
    if (key in TYPES) types.push(TYPES[key]);
    else if (key.startsWith("~") && key.slice(1) in TYPES) notTypes.push(TYPES[key.slice(1)]);
    else if (key === "third-party" || key === "3p") condition.domainType = "thirdParty";
    else if (key === "~third-party" || key === "1p" || key === "first-party") condition.domainType = "firstParty";
    else if (key === "match-case") condition.isUrlFilterCaseSensitive = true;
    else if (key === "important") important = true;
    else if (key === "document" && allow) document = true;
    else if (key === "domain" && value) {
      const list = value.split("|");
      const yes = list.filter((d) => !d.startsWith("~") && /^[a-z0-9.-]+$/.test(d) && !d.endsWith(".*"));
      const no = list.filter((d) => d.startsWith("~")).map((d) => d.slice(1)).filter((d) => /^[a-z0-9.-]+$/.test(d));
      if (yes.length !== list.filter((d) => !d.startsWith("~")).length) return null; // entity rules (example.*) do not translate
      if (yes.length) condition.initiatorDomains = yes;
      if (no.length) condition.excludedInitiatorDomains = no;
    } else if (!HARMLESS.has(key)) return null; // popup, csp, redirect, removeparam, generichide, …: not expressible
  }
  condition.urlFilter = pattern;
  if (document) return { allow: true, important, action: { type: "allowAllRequests" }, condition: { ...condition, resourceTypes: ["main_frame", "sub_frame"] } };
  if (types.length) condition.resourceTypes = types;
  else condition.excludedResourceTypes = [...new Set(["main_frame", ...notTypes])];
  return { allow, important, action: { type: allow ? "allow" : "block" }, condition };
}

/** A list's rules: plain "||domain^" lines batched by domain; every other expressible line a rule of its own. */
export function convert(list, budget = 30000) {
  const batched = { all: new Set(), thirdParty: new Set() };
  const single = [];
  let skipped = 0;
  for (const raw of list.split("\n")) {
    const parsed = parseLine(raw);
    if (!parsed) {
      if (raw.trim() && !raw.startsWith("!") && !/#[@?$%]?#/.test(raw)) skipped++;
      continue;
    }
    const c = parsed.condition;
    const plain = !parsed.allow && !parsed.important && DOMAIN.test(c.urlFilter) && !c.initiatorDomains && !c.excludedInitiatorDomains && !c.resourceTypes && c.excludedResourceTypes.length === 1 && c.domainType !== "firstParty" && !c.isUrlFilterCaseSensitive;
    if (plain) batched[c.domainType ? "thirdParty" : "all"].add(DOMAIN.exec(c.urlFilter)[1]);
    else single.push(parsed);
  }
  const rules = [];
  const push = (rule) => rules.push({ id: rules.length + 1, ...rule });
  // Exceptions first, so a budget cut never drops an exception while keeping what it excepts.
  for (const r of single.filter((r) => r.allow)) push({ priority: r.important ? 4 : 3, action: r.action, condition: r.condition });
  for (const [key, domainType] of [["all", null], ["thirdParty", "thirdParty"]]) {
    const domains = [...batched[key]].filter((d) => key === "all" || !batched.all.has(d)).sort();
    for (let i = 0; i < domains.length; i += CHUNK) push({ priority: 1, action: { type: "block" }, condition: { requestDomains: domains.slice(i, i + CHUNK), excludedResourceTypes: ["main_frame"], ...(domainType ? { domainType } : {}) } });
  }
  let dropped = 0;
  for (const r of single.filter((r) => !r.allow)) {
    if (rules.length >= budget) {
      dropped++;
      continue;
    }
    push({ priority: r.important ? 2 : 1, action: r.action, condition: r.condition });
  }
  const version = /^! Version: (\S+)/m.exec(list)?.[1] ?? "unknown";
  return { rules, version, counts: { domains: batched.all.size + batched.thirdParty.size, patternRules: single.filter((r) => !r.allow).length - dropped, exceptions: single.filter((r) => r.allow).length, notExpressible: skipped, overBudget: dropped } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync(out, { recursive: true });
  const sources = {};
  for (const name of Object.keys(LISTS)) {
    const { rules, version, counts } = convert(await text(name), BUDGET[name]);
    writeFileSync(join(out, `${name}.json`), `${JSON.stringify(rules)}\n`);
    sources[name] = { list: LISTS[name], version, rules: rules.length, ...counts };
    console.log(`${name}: ${version}: ${counts.domains} server domains, ${counts.patternRules} pattern rules, ${counts.exceptions} exceptions, ${counts.notExpressible} lines not expressible, ${counts.overBudget} over budget → ${rules.length} rules`);
  }
  writeFileSync(join(out, "..", "rules-sources.json"), `${JSON.stringify({ generated: new Date().toISOString(), licence: "Derived from EasyList and EasyPrivacy by The EasyList authors (https://easylist.to/), GPL-3.0-or-later or CC BY-SA 3.0 or later.", sources }, null, 2)}\n`);
}
