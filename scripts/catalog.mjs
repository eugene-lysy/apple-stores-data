import { readFile, writeFile, mkdir, appendFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const catalogPath = "stores.json";
const feedURL = "https://data.alltheplaces.xyz/runs/latest/output/apple.geojson";
const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const countries = new Intl.DisplayNames("en", { type: "region" });
const read = async path => JSON.parse(await readFile(path, "utf8"));

function checkURL(value, hosts) {
  assert.equal(typeof value, "string");
  const url = new URL(value);
  assert(url.protocol === "https:" && hosts.includes(url.host) && !url.username && !url.password, value);
}

function validDay(value) {
  return /^\d{4}-\d\d-\d\d$/.test(value) && new Date(value).toISOString().slice(0, 10) === value;
}

export function validate(catalog, previous) {
  assert.equal(catalog.schemaVersion, 1);
  assert(Number.isSafeInteger(catalog.revision) && catalog.revision > 0);
  assert(Array.isArray(catalog.stores) && catalog.stores.length > 0);
  const ids = new Set();
  for (const s of catalog.stores) {
    assert(/^R\d{3,}$/.test(s.id) && !ids.has(s.id), "Invalid or duplicate ID " + s.id);
    ids.add(s.id);
    for (const text of [s.name, s.country, s.address.city, s.address.address1]) {
      assert(typeof text === "string" && text.trim(), "Missing label " + s.id);
    }
    for (const text of [s.region, s.title, s.telephone, s.address.address2, s.address.stateCode,
      s.address.stateName, s.address.postalCode]) {
      assert(text == null || typeof text === "string", "Invalid field " + s.id);
    }
    assert(/^[A-Z]{2}$/.test(s.isoCountryCode));
    checkURL(s.url, ["www.apple.com", "www.apple.com.cn"]);
    for (const image of [s.mainPhotoUrl, s.mainPhoto.variants.medium.x1]) {
      checkURL(image, ["rtlimages.apple.com", "digitalassets-retail.cdn-apple.com"]);
    }
    if (s.openedDate != null) assert(validDay(s.openedDate));
    if (s.closedDate != null) {
      assert(validDay(s.closedDate) && (!s.openedDate || s.closedDate >= s.openedDate));
    }
    if (s.coordinates != null) {
      const { latitude, longitude } = s.coordinates;
      assert(Number.isFinite(latitude) && Math.abs(latitude) <= 90);
      assert(Number.isFinite(longitude) && Math.abs(longitude) <= 180);
    }
    assert(Array.isArray(s.hours.weekly));
    for (const flag of [s.hours.unavailable, s.hours.alwaysOpen]) assert(flag == null || typeof flag === "boolean");
    assert.deepEqual(s.hours.weekly.map(h => h.day), s.hours.unavailable ? [] : days);
    for (const h of s.hours.weekly) {
      assert(h.closed == null || typeof h.closed === "boolean");
      if (!h.closed) {
        for (const time of [h.opens, h.closes]) assert(typeof time === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d:00$|^24:00:00$/.test(time), s.id + " " + time);
      } else assert(h.opens == null && h.closes == null);
    }
  }
  if (previous) {
    if (previous.revision) assert(catalog.revision >= previous.revision, "Revision cannot decrease");
    const next = new Map(catalog.stores.map(s => [s.id, s]));
    for (const old of previous.stores) {
      const current = next.get(old.id);
      assert(current, "Missing historical ID " + old.id);
      if (old.openedDate) assert(current.openedDate, "Lost opening date " + old.id);
    }
    if (previous.revision && JSON.stringify(previous.stores) !== JSON.stringify(catalog.stores)) {
      assert(catalog.revision > previous.revision, "Increment revision for changed records");
    }
  }
}

export function checkRelease(catalog, previous) {
  validate(catalog, previous);
  assert(catalog.stores.some(s => !s.closedDate), "No active stores");
  for (const s of catalog.stores) assert(s.openedDate, "Verify opening date for " + s.id);
  assert(Buffer.byteLength(JSON.stringify(catalog)) <= 5_000_000, "Catalog exceeds app limit");
}

// Only accept a single time span per weekday. Preserve the last schedule on ambiguous input.
export function parseHours(value) {
  if (typeof value !== "string" || !value) return null;
  if (value === "24/7") value = "Mo-Su 00:00-24:00";
  const slots = new Map();
  const codes = days.map(day => day.slice(0, 2));
  for (const group of value.split(/;\s*/)) {
    const match = /^([A-Za-z,-]+) (\d\d:\d\d)-(\d\d:\d\d)$/.exec(group);
    if (!match) return null;
    const [, labels, opens, closes] = match;
    const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if (!clock.test(opens) || !(clock.test(closes) || closes === "24:00") || opens >= closes) return null;
    for (const label of labels.split(",")) {
      const [start, end = start, extra] = label.split("-");
      const first = codes.indexOf(start), last = codes.indexOf(end);
      if (extra !== undefined || first < 0 || first > last) return null;
      for (const day of days.slice(first, last + 1)) {
        if (slots.has(day)) return null;
        slots.set(day, { day, opens: opens + ":00", closes: closes + ":00" });
      }
    }
  }
  const weekly = days.map(day => slots.get(day) ?? { day, closed: true });
  return { weekly, unavailable: false, alwaysOpen: weekly.every(h => h.opens === "00:00:00" && h.closes === "24:00:00") };
}

function photos(image) {
  const preview = new URL(image);
  if (preview.hostname === "rtlimages.apple.com") {
    preview.searchParams.set("resize", "1068:598");
  }
  return { mainPhotoUrl: image, mainPhoto: { variants: { medium: { x1: preview.href.replace("1068%3A598", "1068:598") } } } };
}

export function discover(previous, feed) {
  validate(previous);
  assert.equal(feed.type, "FeatureCollection");
  const stores = structuredClone(previous.stores);
  const byId = new Map(stores.map(s => [s.id, s]));
  const seen = new Set();
  const changes = [];
  const review = [];
  for (const { properties: p, geometry } of feed.features) {
    const id = p.ref;
    assert(p["@spider"] === "apple" && /^R\d{3,}$/.test(id) && !seen.has(id), "Bad feed ID " + id);
    seen.add(id);
    const code = p["addr:country"];
    const hours = parseHours(p.opening_hours);
    const old = byId.get(id);
    if (!old) {
      const [longitude, latitude] = geometry.coordinates;
      const region = p["addr:state"];
      stores.push({
        id, name: p.branch, country: stores.find(s => s.isoCountryCode === code)?.country ?? countries.of(code),
        isoCountryCode: code, region, url: p.website, openedDate: null, closedDate: null,
        address: { address1: p["addr:street_address"], city: p["addr:city"], stateName: region, postalCode: p["addr:postcode"] },
        telephone: p.phone, coordinates: { latitude, longitude }, ...photos(p.image),
        hours: hours ?? { weekly: [], unavailable: true }
      });
      changes.push(id + " new: verify opening, English address, photo and hours before merging");
      continue;
    }
    if (old.closedDate || code !== old.isoCountryCode) {
      review.push(id + " status or country conflict");
      continue;
    }
    if (p.branch !== old.name || p["addr:city"] !== old.address.city ||
        p["addr:street_address"] !== [old.address.address1, old.address.address2].filter(Boolean).join(" ")) {
      review.push(id + " check address/name against localized source: " + p.website);
    }
    if (p.image && p.image !== old.mainPhotoUrl) {
      Object.assign(old, photos(p.image));
      changes.push(id + " image");
    }
    if (!hours) review.push(id + " hours unavailable or unsupported");
    else if (JSON.stringify(old.hours) !== JSON.stringify(hours)) {
      old.hours = hours;
      changes.push(id + " weekly hours");
    }
  }
  const active = previous.stores.filter(s => !s.closedDate);
  const missing = active.filter(s => !seen.has(s.id));
  assert(missing.length <= active.length * 0.05, "Incomplete source, missing over 5% of active IDs");
  for (const s of missing) review.push(s.id + " missing, verify before marking closed");
  const catalog = { ...previous, stores, revision: previous.revision + (changes.length ? 1 : 0) };
  validate(catalog, previous);
  return { catalog, changes, review };
}

async function fetchFeed() {
  const response = await fetch(feedURL, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw Error("Feed status " + response.status);
  return response.json();
}

// One line per store keeps the generated diff reviewable.
async function save(catalog) {
  validate(catalog);
  const rows = catalog.stores.map(s => JSON.stringify(s)).join(",\n");
  await writeFile(catalogPath, '{"schemaVersion":1,"revision":' + catalog.revision + ',"stores":[\n' + rows + '\n]}\n');
}

async function main([command, input]) {
  const previous = await read(catalogPath);
  if (command === "discover" || command === "preview") {
    const result = discover(previous, input ? await read(input) : await fetchFeed());
    console.log(result.changes.join("\n"));
    console.log("Review only:\n" + result.review.join("\n"));
    if (process.env.GITHUB_STEP_SUMMARY) {
      const warnings = result.review.filter(line => !line.includes("check address/name"));
      const report = [
        "## Catalog discovery", ...result.changes, ...warnings,
        (result.review.length - warnings.length) + " name/address differences left unchanged (see log)."
      ];
      await appendFile(process.env.GITHUB_STEP_SUMMARY, report.join("\n\n") + "\n");
    }
    if (command === "discover" && result.changes.length) await save(result.catalog);
  } else if (command === "publish") {
    checkRelease(previous, input ? await read(input) : undefined);
    await mkdir("site", { recursive: true });
    await writeFile("site/stores.json", JSON.stringify(previous));
  } else if (command === "check") {
    checkRelease(previous, input ? await read(input) : undefined);
    console.log("Catalog OK:", previous.stores.length, "records, revision", previous.revision);
  } else throw Error("Expected preview, discover, check or publish");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
