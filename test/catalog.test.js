import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Catalog, parseCatalog, groupListings, mergeDrops } from '../src/catalog.js';
import { Store } from '../src/store.js';

const start = Date.parse('2026-12-01T10:00:00Z');
const minute = 60_000;
const iso = (offset) => new Date(start + offset * minute).toISOString();
const campaign = {
  id: 'one', name: 'Festival', game: { id: '88' }, startAt: iso(-5), endAt: iso(120),
  self: { isAccountConnected: true }, allow: { isEnabled: true },
  timeBasedDrops: [
    { id: 'a', name: 'Item', requiredMinutesWatched: 15, self: { isClaimed: true },
      benefitEdges: [{ benefit: { name: 'Cap', imageAssetURL: 'https://other.invalid/image.png' } }] },
    { id: 'b', name: 'Bonus', requiredMinutesWatched: 0, requiredSubs: 2 },
  ],
};
const next = { ...campaign, id: 'two', startAt: iso(5) };
const feed = (...rewards) => ({ games: [{ gameId: '88', gameDisplayName: 'Example', rewards }] });

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { time: start, requests: [], response: () => Response.json(feed(campaign, next)) };
  env.create = () => new Catalog({
    file: path.join(dir, 'dropsalerts.json'), log() {}, now: () => env.time,
    fetchImpl: async (url, opts) => {
      env.requests.push({ url, opts });
      return env.response();
    },
  });
  return env;
}

test('normalizes public listings, avoids untrusted images and discards account fields', () => {
  const entries = parseCatalog(feed(null, campaign, campaign, { ...next, endAt: iso(-1) }, { ...next, game: { id: '99' } }));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].restricted, true);
  assert.equal(entries[0].drops[0].name, 'Cap');
  assert.equal(entries[0].drops[0].minutes, 15);
  assert.equal(entries[0].drops[0].image, undefined);
  assert.equal(entries[0].drops[1].subs, 2);
  assert.equal(entries[0].self, undefined);
  assert.equal(entries[0].drops[0].self, undefined);
});

test('matching Twitch campaign takes precedence and public data never changes progress', () => {
  const store = new Store();
  store.ingest({ ...campaign, self: { isAccountConnected: false },
    timeBasedDrops: [{ id: 'a', requiredMinutesWatched: 60, self: { currentMinutesWatched: 23 } }] });
  const result = groupListings(parseCatalog(feed(campaign, next)), store, start);
  assert.deepEqual(result.get('88').map((c) => c.id), ['two']);
  assert.equal(store.campaigns.size, 1);
  assert.equal(store.campaigns.get('one').accountConnected, false);
  assert.equal(store.drops.get('a').current, 23);
  assert.equal(store.drops.size, 1);
});

test('a fresh inventory can confirm listed rewards even after Twitch removes the in-progress campaign', () => {
  const store = new Store();
  const reward = (id, benefit) => ({ id, name: id, requiredMinutesWatched: 15,
    benefitEdges: [{ benefit: { id: benefit } }] });
  const [listing] = parseCatalog(feed({ ...campaign, timeBasedDrops: [
    reward('cap', 'b1'), reward('coat', 'b2'), reward('tier1', 'shared'), reward('tier2', 'shared'),
  ] }));
  const archive = { id: 'one', __typename: 'DropCampaign', game: { id: '88' } };
  store.ingest({ currentUser: { id: 'alice', inventory: {
    dropCampaignsInProgress: [],
    earnedDropRewards: { edges: ['b1', 'shared'].map(id => ({
      node: { status: 'CLAIMED', item: { id }, campaign: archive },
    })) },
    gameEventDrops: [{ id: 'b2', lastAwardedAt: iso(-1) }],
  } } });
  assert.deepEqual(store.farmableCampaigns('88', start), []);
  const claims = () => store.listingForAccount(listing).drops.filter(d => d.claimed).map(d => d.id);
  assert.deepEqual(claims(), ['cap', 'coat']);
  store.setListings([listing]);
  store.ingest({ id: 'one', game: { id: '88' }, timeBasedDrops: [{ id: 'cap', requiredMinutesWatched: 15 }] });
  assert.deepEqual(store.farmableCampaigns('88', start), []);
  store.setListings([]);
  assert.equal(store.farmableCampaigns('88', start).length, 1);
  store.ingest({ currentUser: { id: 'bob' } });
  assert.deepEqual(claims(), []);
});

test('catalogue corrections update the schedule until Twitch supplies its own requirements', () => {
  const store = new Store();
  const update = (minutes) => store.setListings(parseCatalog(feed({ ...campaign,
    timeBasedDrops: [{ id: 'a', name: 'Cap', requiredMinutesWatched: minutes }] })));
  update(10);
  store.ingest({ id: 'one', timeBasedDrops: [{ id: 'a', self: { currentMinutesWatched: 10 } }] });
  assert.equal(store.farmableCampaigns('88', start).length, 0);
  assert.deepEqual([...update(30)], ['88']);
  assert.equal(update(30).size, 0);
  assert.equal(store.farmableCampaigns('88', start).length, 1);
  assert.equal(store.drops.get('a').required, 30);
  store.setListings([]);
  assert.equal(store.drops.get('a').required, undefined);
  update(30);
  store.ingest({ id: 'one', timeBasedDrops: [{ id: 'a', requiredMinutesWatched: 30 }] });
  assert.equal(update(5).size, 0);
  assert.equal(store.drops.get('a').required, 30);
  store.applyProgress('a', 11, 40);
  update(20);
  assert.equal(store.drops.get('a').required, 40);
});

test('anonymous single-flight refresh, 5-minute cadence and persisted notification baseline', async (t) => {
  const env = setup(t);
  const c = env.create();
  assert.deepEqual(await Promise.all([c.refresh(), c.refresh()]), [[], []]);
  assert.equal(c.listings().length, 2);
  const [{ url, opts }] = env.requests;
  assert.equal(url, 'https://dropsalerts.com/api/twitch/drops');
  assert.equal(opts.headers, undefined);
  assert.equal(opts.redirect, 'error');
  env.time += 4 * minute;
  const restarted = env.create();
  assert.equal(restarted.listings().length, 2);
  await restarted.refresh();
  assert.equal(env.requests.length, 1);
  env.time += minute;
  assert.deepEqual((await restarted.refresh()).map((c) => c.id), ['two']);
  assert.equal(env.requests.length, 2);
  env.time += 5 * minute;
  assert.deepEqual(await env.create().refresh(), []);
  env.time = start + 120 * minute;
  assert.equal(restarted.listings().length, 0);
});

test('rate limits, bad payloads and timeouts preserve fresh cache, then expire and recover', async (t) => {
  const env = setup(t);
  const c = env.create();
  await c.refresh();
  env.time += 15 * minute;
  env.response = () => new Response(null, { status: 429, headers: { 'Retry-After': '1800' } });
  await c.refresh();
  assert.equal(c.status(), 'cached');
  env.time += 16 * minute;
  await c.refresh();
  assert.equal(env.requests.length, 2);
  env.time += 14 * minute;
  env.response = () => Response.json({ games: [] });
  await c.refresh();
  assert.equal(env.requests.length, 3);
  assert.equal(env.create().listings().length, 2);
  env.time += 15 * minute;
  env.response = () => { throw new Error('timeout'); };
  await c.refresh();
  assert.equal(c.listings().length, 2);
  env.time = start + 1441 * minute;
  assert.equal(c.status(), 'unavailable');
  assert.equal(c.listings().length, 0);
  env.response = () => Response.json(feed({ ...campaign, endAt: iso(1500) }));
  await c.refresh();
  assert.equal(c.status(), 'ready');
  assert.equal(c.listings().length, 1);
});

test('discovery history counts new active campaigns once, including after a restart', async (t) => {
  const env = setup(t);
  const c = env.create();
  await c.refresh();
  const initial = c.snapshot();
  assert.equal(initial.active, 1);
  assert.equal(initial.upcoming, 1);
  assert.equal(initial.nextCheck, start + 5 * minute);
  assert.deepEqual(initial.discoveries, []);
  env.time += 5 * minute;
  await c.refresh();
  const restarted = env.create();
  assert.deepEqual(restarted.snapshot().discoveries, [
    { at: env.time, id: 'two', gameName: 'Example', name: 'Festival' },
  ]);
  assert.equal(restarted.snapshot().active, 2);
  assert.equal(restarted.snapshot().upcoming, 0);
  for (let i = 0; i < 13; i++) {
    env.time += 5 * minute;
    await restarted.refresh();
  }
  assert.equal(restarted.snapshot().checks.length, 12);
  assert.equal(restarted.snapshot().checks[0].added, 0);
  assert.equal(restarted.snapshot().discoveries.length, 1);
  env.time += 8 * 86400000;
  assert.deepEqual(restarted.snapshot().discoveries, []);
});

test('manual checks reset the schedule, avoid duplicate requests and respect retry delays', async (t) => {
  const env = setup(t);
  const c = env.create();
  const manual = () => c.refresh({ manual: true });
  await c.refresh();
  env.time += minute;
  const pending = manual();
  assert.equal(c.snapshot().checking, true);
  await assert.rejects(manual(), /in progress/);
  await pending;
  assert.equal(c.nextCheck, env.time + 5 * minute);
  assert.equal(c.snapshot().checks[0].manual, true);
  await assert.rejects(manual(), /wait/i);
  env.time += 4 * minute;
  await c.refresh();
  assert.equal(env.requests.length, 2);
  env.response = () => new Response(null, { status: 429, headers: { 'Retry-After': '900' } });
  await manual();
  assert.equal(c.snapshot().checks[0].failed, true);
  assert.equal(c.snapshot().manualAt, env.time + 15 * minute);
  assert.equal(c.snapshot().checkedAt, start + minute);
  env.time += 6 * minute;
  await assert.rejects(manual(), /wait/i);
  assert.equal(env.requests.length, 3);
});

test('first load can fail without blocking the dashboard', async (t) => {
  const env = setup(t);
  env.response = () => new Response('invalid json');
  const c = env.create();
  assert.deepEqual(await c.refresh(), []);
  assert.equal(c.status(), 'unavailable');
  assert.equal(c.listings().length, 0);
});

test('ignores a damaged cache and keeps working when the cache directory cannot be written', async (t) => {
  const env = setup(t);
  const c = env.create();
  fs.writeFileSync(c.file, '{broken');
  const restarted = env.create();
  assert.equal(restarted.status(), 'loading');
  restarted.file = path.join(c.file, 'invalid');
  await restarted.refresh();
  assert.equal(restarted.status(), 'ready');
  assert.equal(restarted.listings().length, 2);
});

test('merges by drop ID, preserves both sources, and ignores public progress', () => {
  const [listing] = parseCatalog(feed(campaign));
  const inventory = [
    { id: 'other', name: 'Cap', claimed: true, required: 10, current: 10 },
    { id: 'a', required: 60, current: 23, claimed: false },
  ];
  const merged = mergeDrops(listing, inventory);
  assert.deepEqual(merged.map((d) => d.id), ['a', 'b', 'other']);
  assert.equal(merged[0].name, 'Cap');
  assert.equal(merged[0].current, 23);
  assert.equal(merged[0].required, 60);
  assert.equal(merged[0].claimed, false);
  assert.equal(merged[1].subs, 2);
  assert.equal(merged[1].publicOnly, true);
  assert.equal(merged[1].claimed, undefined);
  assert.equal(merged[2].claimed, true);
  assert.equal(inventory.length, 2);
  assert.equal(listing.drops[0].current, undefined);
});

test('partial inventory gains missing metadata and channel restrictions without adding personal rewards', () => {
  const store = new Store();
  const entries = parseCatalog(feed({ ...campaign, allow: { isEnabled: true, channels: [{ name: 'Good' }] } }));
  store.setListings(entries);
  assert.equal(store.campaigns.size, 0);
  store.ingest({ id: 'one', timeBasedDrops: [{ id: 'a', self: { currentMinutesWatched: 7 } }] });
  const result = store.campaigns.get('one');
  assert.equal(result.gameId, '88');
  assert.equal(store.drops.size, 1);
  assert.equal(store.drops.get('a').current, 7);
  assert.equal(store.drops.get('a').required, 15);
  assert.equal(store.drops.get('a').claimed, false);
  assert.equal(store.channelAllowed(result, 'other'), false);
  assert.equal(store.channelAllowed(result, 'good'), true);
  store.ingest({ id: 'one', __typename: 'DropCampaign', allow: { isEnabled: false } });
  assert.equal(store.channelAllowed(store.campaigns.get('one'), 'other'), true);
});

test('failed check and provider cooldown survive restart without replacing the last good feed', async t => {
  const env = setup(t);
  const c = env.create();
  await c.refresh();
  env.time += 5 * minute;
  env.response = () => new Response(null, { status: 429, headers: { 'Retry-After': '3600' } });
  await c.refresh();
  const restarted = env.create();
  assert.equal(restarted.status(), 'cached');
  assert.equal(restarted.snapshot().checkedAt, start);
  assert.equal(restarted.snapshot().checks[0].failed, true);
  assert.equal(restarted.listings().length, 2);
  env.time += 59 * minute;
  await restarted.refresh();
  await assert.rejects(restarted.refresh({ manual: true }), /wait/i);
  assert.equal(env.requests.length, 2);
  env.time += minute;
  env.response = () => Response.json(feed(campaign, next));
  assert.deepEqual((await restarted.refresh()).map(e => e.id), ['two']);
  assert.equal(env.create().status(), 'ready');
});

test('a failed first manual check keeps its cooldown and history without a feed', async t => {
  const env = setup(t);
  env.response = () => new Response(null, { status: 503 });
  await env.create().refresh({ manual: true });
  const restarted = env.create();
  assert.equal(restarted.status(), 'unavailable');
  assert.equal(restarted.snapshot().checks[0].manual, true);
  await assert.rejects(restarted.refresh({ manual: true }), /wait/i);
  await restarted.refresh();
  assert.equal(env.requests.length, 1);
  env.time += 30_000;
  env.response = () => Response.json(feed(campaign));
  assert.deepEqual(await restarted.refresh({ manual: true }), []);
  assert.equal(env.create().snapshot().checks.length, 2);
});

test('cache expiry never shortens a longer retry interval', async t => {
  const env = setup(t);
  const c = env.create();
  await c.refresh();
  env.time += 5 * minute;
  env.response = () => new Response(null, { status: 503, headers: { 'Retry-After': iso(1600) } });
  await c.refresh();
  env.time = start + 1500 * minute;
  const restarted = env.create();
  assert.equal(restarted.listings().length, 0);
  await restarted.refresh();
  assert.equal(env.requests.length, 2);
  await assert.rejects(restarted.refresh({ manual: true }), /wait/i);
});
