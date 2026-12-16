/** The EasyList → declarativeNetRequest converter: what it keeps, what it refuses to approximate. */
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain .mjs script, no types
import { convert, parseLine } from "../scripts/build-network-rules.mjs";

test("server, path, type, third-party and per-site rules convert; exceptions become higher-priority allows", () => {
  assert.deepEqual(parseLine("||ads.example.com^"), { allow: false, important: false, action: { type: "block" }, condition: { urlFilter: "||ads.example.com^", excludedResourceTypes: ["main_frame"] } });
  assert.deepEqual(parseLine("||cdn.example.com/ads/*$script,third-party").condition, { domainType: "thirdParty", urlFilter: "||cdn.example.com/ads/*", resourceTypes: ["script"] });
  assert.deepEqual(parseLine("||t.example^$domain=a.com|~b.a.com").condition, { initiatorDomains: ["a.com"], excludedInitiatorDomains: ["b.a.com"], urlFilter: "||t.example^", excludedResourceTypes: ["main_frame"] });
  assert.equal(parseLine("@@||ads.example.com/ok.js$script").action.type, "allow");
  assert.equal(parseLine("@@||example.com^$document").action.type, "allowAllRequests");
});

test("what Chrome cannot express is left out, not approximated", () => {
  for (const line of ["example.com##.ad-banner", "##.sponsored", "||x.com^$popup", "||x.com^$csp=script-src 'none'", "||x.com^$redirect=noop.js", "/banner[0-9]+/", "||x.com^$domain=example.*", "! comment", "[Adblock Plus 2.0]", "||ü.com^"]) {
    assert.equal(parseLine(line), null, line);
  }
});

test("a list: plain domains batch into few rules; exceptions come first; a domain is never blocked as a page load", () => {
  const list = ["! Version: 1", "||a.com^", "||b.com^", "||c.com^$third-party", "||d.com/ads/", "@@||a.com/ok^"].join("\n");
  const { rules, version, counts } = convert(list);
  assert.equal(version, "1");
  assert.equal(counts.domains, 3);
  assert.equal(rules[0].action.type, "allow");
  const batch = rules.find((r: { condition: { requestDomains?: string[] } }) => r.condition.requestDomains?.includes("a.com"));
  assert.deepEqual(batch.condition.requestDomains, ["a.com", "b.com"]);
  assert.ok(rules.every((r: { action: { type: string }; condition: { excludedResourceTypes?: string[]; resourceTypes?: string[] } }) => r.action.type !== "block" || r.condition.excludedResourceTypes?.includes("main_frame") || (r.condition.resourceTypes && !r.condition.resourceTypes.includes("main_frame"))));
  assert.equal(new Set(rules.map((r: { id: number }) => r.id)).size, rules.length);
});
