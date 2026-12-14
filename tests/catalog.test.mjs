import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { checkRelease, discover, parseHours } from "../scripts/catalog.mjs";

const seed = JSON.parse(await readFile("stores.json", "utf8"));
const first = seed.stores.find(s => !s.closedDate);
const base = { ...seed, stores: [first] };
function feature(id) {
  return {
    properties: {
      "@spider": "apple", ref: id, branch: "Local name", "addr:country": first.isoCountryCode,
      "addr:city": "Local city", "addr:street_address": "123 Local Street",
      website: first.url, image: first.mainPhotoUrl, opening_hours: "Mo-Sa 10:00-20:00; Su 11:00-18:00"
    },
    geometry: { type: "Point", coordinates: [11, 22] }
  };
}
const feed = (...ids) => ({ type: "FeatureCollection", features: ids.map(feature) });

test("only complete, versioned updates with historical IDs can ship", () => {
  checkRelease(seed);
  const changed = structuredClone(base);
  changed.stores[0].name = "Changed";
  assert.throws(() => checkRelease(changed, base), /revision/);
  assert.throws(() => checkRelease(base, seed), /Missing historical/);
  for (const bad of [{ openedDate: "2026-02-30" }, { telephone: 123 }, { url: "https://example.org/" }]) {
    assert.throws(() => checkRelease({ ...base, stores: [{ ...first, ...bad }] }));
  }
});

test("discovery preserves English metadata, requires opening date review and is repeatable", () => {
  const input = feed(first.id, "R99999");
  const { catalog } = discover(base, input);
  assert.equal(catalog.revision, base.revision + 1);
  assert.equal(catalog.stores[0].name, first.name);
  assert.deepEqual(catalog.stores[0].address, first.address);
  assert.equal(catalog.stores[1].coordinates.latitude, 22);
  assert.throws(() => checkRelease(catalog, base), /R99999/);
  catalog.stores[1].openedDate = "2026-12-10";
  checkRelease(catalog, base);
  assert.deepEqual(discover(catalog, input).catalog, catalog);
});

test("missing, duplicate, conflicting or ambiguous records cannot silently replace a store", () => {
  assert.throws(() => discover(base, feed()), /Incomplete/);
  assert.throws(() => discover(base, feed(first.id, first.id)), /Bad feed/);
  const input = feed(first.id);
  input.features[0].properties.opening_hours = "by appointment";
  assert.deepEqual(discover(base, input).catalog, base);
  input.features[0].properties["addr:country"] = "XX";
  assert.deepEqual(discover(base, input).catalog, base);
  const closed = { ...base, stores: [{ ...first, closedDate: "2026-12-10" }] };
  assert.deepEqual(discover(closed, input).catalog, closed);
});

test("hours support days, ranges and all-day; reject ambiguous overlaps and invalid times", () => {
  const hours = parseHours("Mo,We-Fr 10:30-19:00");
  assert.equal(hours.weekly[0].opens, "10:30:00");
  assert.equal(hours.weekly[1].closed, true);
  assert.equal(hours.weekly[4].closes, "19:00:00");
  assert(parseHours("24/7").alwaysOpen);
  for (const value of ["Mo-Fr 10:00-18:00; Fr 12:00-15:00", "Mo 09:60-18:00", "Mo 22:00-06:00", "unknown"]) {
    assert.equal(parseHours(value), null);
  }
});
