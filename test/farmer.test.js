import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { Farmer } from '../src/farmer.js';
import { Store } from '../src/store.js';
import { TwitchBrowser } from '../src/twitch.js';

const until = async (check) => {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(check(), 'condition not reached');
};

// A browser stand-in where the campaigns page shows whatever `listing` holds.
function setup({ catalog, listing, games = [{ id: 'g1', name: 'Quiet Game' }], streams = [], playerReloadHours = 4, farmOrder, onClaim, onKickstartNeeded, onAutoStarted, kickstartState, refuse = false, prepare = () => {} }) {
  const store = new Store();
  const browser = new EventEmitter();
  const calls = { campaigns: 0, reloads: 0, findStreams: 0 };
  let videoTime = 0;
  Object.assign(browser, {
    closed: false,
    listing,
    async isLoggedIn() {
      if (browser.closed) throw new Error('closed');
      return true;
    },
    async loadCampaigns() {
      calls.campaigns++;
      if (browser.refuse) {
        store.ingest({ errors: [{ path: ['currentUser', 'dropCampaigns'], extensions: { code: 'IntegrityCheckFailed' } }], data: { currentUser: { dropCampaigns: null } } });
        return;
      }
      store.ingest({ data: { currentUser: { id: '1', login: 'me', dropCampaigns: browser.listing } } });
    },
    // The inventory page, when a test sets one.
    loadInventory: async () => {
      if (browser.inventory) store.ingest(browser.inventory);
    },
    claimAll: async () => 0,
    findStreams: async (gameId) => {
      calls.findStreams++;
      return typeof streams === 'function' ? streams(gameId) : streams;
    },
    isChannelLive: async () => false,
    stopWatching: async () => {},
    clearHelper: async () => {},
    watch: async () => {},
    playerHealth: async () => ({ login: 'streamer', videoTime: (videoTime += 30), gameHref: null }),
    reloadPlayer: async () => {
      calls.reloads++;
    },
  });
  const config = { games, autoClaim: true, inventoryRefreshMinutes: 5, campaignRefreshMinutes: 30, playerReloadHours, farmOrder };
  const farmer = new Farmer({ catalog, browser, store, config, log: (m) => process.env.DEBUG_FARMER && console.log('LOG', new Date().toISOString(), m), onChange: () => {}, onGameFound: () => {}, onClaim, onKickstartNeeded, onAutoStarted, kickstartState });
  const stop = async () => {
    browser.closed = true;
    farmer.wake();
    await running;
  };
  const logs = [];
  farmer.log = (m, level) => logs.push({ m, level });
  browser.refuse = refuse;
  prepare(browser, store);
  const running = farmer.run();
  return { farmer, browser, calls, stop, logs };
}

const other = { id: 'c9', status: 'ACTIVE', endAt: '2099-01-01T00:00:00Z', game: { id: 'other', displayName: 'Other', __typename: 'Game' }, self: { isAccountConnected: true }, __typename: 'DropCampaign' };
const event = { ...other, id: 'c1', game: { id: 'g1', displayName: 'Quiet Game', __typename: 'Game' } };

test('a selected game with no event goes dormant for 3 days', async () => {
  const { farmer, stop } = setup({ listing: [other] });
  await until(() => farmer.phase === 'dormant');
  const { reason, nextCheckAt } = farmer.dormant.get('g1');
  assert.equal(reason, 'No active event');
  assert.ok(Math.abs(nextCheckAt - Date.now() - 72 * 3600_000) < 60_000);
  await stop();
});

test('a dormant wait makes no Twitch requests until the recheck is due', async () => {
  const { farmer, calls, stop } = setup({ listing: [other] });
  await until(() => farmer.phase === 'dormant');
  const before = calls.campaigns;
  farmer.wake();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(calls.campaigns, before);
  await stop();
});

test('a due recheck that finds an event wakes the game', async () => {
  const { farmer, browser, calls, stop } = setup({ listing: [other] });
  await until(() => farmer.phase === 'dormant');
  const before = calls.campaigns;
  browser.listing = [other, event];
  farmer.dormant.get('g1').nextCheckAt = Date.now() - 1;
  farmer.wake();
  await until(() => calls.campaigns > before && !farmer.dormant.has('g1'));
  await stop();
});

test('a failed campaigns load does not make games dormant', async () => {
  const { farmer, stop } = setup({ listing: [] });
  await until(() => farmer.phase === 'idle');
  assert.equal(farmer.dormant.size, 0);
  await stop();
});

test('a dormant game wakes for an announced campaign before the 3-day recheck', async () => {
  const startAt = new Date(Date.now() + 3600_000).toISOString();
  const upcoming = { ...event, status: 'UPCOMING', startAt };
  const { farmer, stop } = setup({ listing: [other, upcoming] });
  await until(() => farmer.phase === 'dormant');
  assert.ok(farmer.dormant.get('g1').nextCheckAt < Date.now() + 2 * 3600_000);
  await stop();
});

// Moves the clock forward in 30-second steps, the player's health check interval.
async function advance(t, minutes) {
  for (let i = 0; i < minutes * 2; i++) {
    t.mock.timers.tick(30_000);
    for (let j = 0; j < 4; j++) await new Promise((r) => setImmediate(r));
  }
}

const stream = { login: 'streamer', displayName: 'Streamer', viewers: 5 };

test('the stream reloads once the reload interval has passed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const { farmer, calls, stop } = setup({ listing: [event], streams: [stream], playerReloadHours: 1 });
  for (let i = 0; i < 20 && farmer.phase !== 'watching'; i++) await new Promise((r) => setImmediate(r));
  assert.equal(farmer.phase, 'watching');

  await advance(t, 58);
  assert.equal(calls.reloads, 0);
  await advance(t, 4);
  assert.equal(calls.reloads, 1);
  assert.equal(farmer.watching.login, 'streamer');
  await advance(t, 62);
  assert.equal(calls.reloads, 2);
  await stop();
});

test('setting the reload interval to 0 turns it off', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const { farmer, calls, stop } = setup({ listing: [event], streams: [stream], playerReloadHours: 0 });
  for (let i = 0; i < 20 && farmer.phase !== 'watching'; i++) await new Promise((r) => setImmediate(r));
  await advance(t, 120);
  assert.equal(calls.reloads, 0);
  await stop();
});

test('time asleep does not count as a channel giving no progress', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const withDrops = { ...event, timeBasedDrops: [{ id: 'd1', requiredMinutesWatched: 600, self: { currentMinutesWatched: 0 }, __typename: 'TimeBasedDrop' }] };
  const { farmer, stop } = setup({ listing: [withDrops], streams: [stream], playerReloadHours: 0 });
  for (let i = 0; i < 20 && farmer.phase !== 'watching'; i++) await new Promise((r) => setImmediate(r));
  assert.equal(farmer.watching?.login, 'streamer');

  t.mock.timers.tick(70 * 60_000); // the computer sleeps for 70 minutes
  for (let j = 0; j < 4; j++) await new Promise((r) => setImmediate(r));
  await advance(t, 10);
  assert.equal(farmer.watching?.login, 'streamer');
  await stop();
});

// Two selected games, each with a live stream; 'late' is first in the dashboard order.
function twoGames(farmOrder) {
  const camp = (id, endAt) => ({ id: `c-${id}`, status: 'ACTIVE', endAt, game: { id, displayName: id, __typename: 'Game' }, self: { isAccountConnected: true }, __typename: 'DropCampaign' });
  return setup({
    listing: [camp('late', '2099-01-01T00:00:00Z'), camp('soon', '2090-01-01T00:00:00Z')],
    games: [{ id: 'late', name: 'late' }, { id: 'soon', name: 'soon' }],
    streams: (gameId) => [{ login: `${gameId}-streamer`, displayName: gameId, viewers: 5 }],
    farmOrder,
  });
}

test('the campaign ending soonest is farmed first', async () => {
  const { farmer, stop } = twoGames('ending');
  await until(() => farmer.phase === 'watching');
  assert.equal(farmer.watching.gameId, 'soon');
  await stop();
});

test('"my order" farms the games in the dashboard order', async () => {
  const { farmer, stop } = twoGames('priority');
  await until(() => farmer.phase === 'watching');
  assert.equal(farmer.watching.gameId, 'late');
  await stop();
});

test('drops claimed while running are reported once; earlier claims are not', async () => {
  const drop = (id, self) => ({ id, name: id, requiredMinutesWatched: 30, self, __typename: 'TimeBasedDrop' });
  const listing = [{ ...event, timeBasedDrops: [drop('old', { currentMinutesWatched: 30 }), drop('new', { currentMinutesWatched: 30 })] }];
  const inventory = (claimedNew) => ({
    data: { currentUser: { inventory: { dropCampaignsInProgress: [{ id: 'c1', timeBasedDrops: [drop('old', { isClaimed: true }), drop('new', { isClaimed: claimedNew })] }] } } },
  });
  const claims = [];
  const { farmer, browser, stop } = setup({ listing, onClaim: (d) => claims.push(d.id) });
  browser.inventory = inventory(false);
  await until(() => farmer.lastInventoryRefresh > 0);
  assert.deepEqual(claims, []);

  browser.inventory = inventory(true);
  const before = farmer.lastInventoryRefresh;
  farmer.wake({ refresh: true });
  await until(() => farmer.lastInventoryRefresh > before);
  farmer.wake({ refresh: true });
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(claims, ['new']);
  await stop();
});

test('the first auto-claim reports only the drop confirmed after the click, once', async () => {
  const claims = [];
  let clicked = false;
  const { farmer, stop, logs } = setup({
    listing: [], games: [], onClaim: d => claims.push(d.id),
    prepare(browser, store) {
      browser.loadInventory = async () => {
        store.ingest({ ...event, timeBasedDrops: [
          { id: 'old', requiredMinutesWatched: 10, self: { isClaimed: true } },
          { id: 'new', requiredMinutesWatched: 10, self: { isClaimed: clicked } },
        ] });
        browser.inventoryConfirmed = true;
      };
      const button = { isVisible: async () => !clicked, click: async () => { clicked = true; } };
      browser.helper = { getByRole: () => ({ nth: () => button }), waitForTimeout: async () => {} };
      browser.claimAll = TwitchBrowser.prototype.claimAll;
    },
  });
  try {
    await until(() => farmer.lastInventoryRefresh > 0);
    assert.equal(clicked, true);
    assert.deepEqual(claims, ['new']);
    assert.ok(!logs.some(l => l.m.includes('Waiting for Twitch inventory confirmation')));
    const before = farmer.lastInventoryRefresh;
    farmer.wake({ refresh: true });
    await until(() => farmer.lastInventoryRefresh > before);
    assert.deepEqual(claims, ['new']);
  } finally { await stop(); }
});

test('another account’s previously claimed drop does not trigger a notification', async () => {
  const claims = [];
  const inventory = (id, isClaimed) => ({ currentUser: { id, login: id, inventory: {
    dropCampaignsInProgress: [{ ...event, timeBasedDrops: [{ id: 'a', requiredMinutesWatched: 10, self: { isClaimed } }] }],
  } } });
  const { farmer, browser, stop } = setup({
    games: [], catalog: { listings: () => [publicEvent] }, onClaim: d => claims.push(d.id),
    prepare(b) { b.inventory = inventory('1', false); },
  });
  try {
    await until(() => farmer.lastInventoryRefresh > 0);
    const before = farmer.lastInventoryRefresh;
    browser.inventory = inventory('2', true);
    farmer.wake({ refresh: true });
    await until(() => farmer.lastInventoryRefresh > before);
    assert.deepEqual(claims, []);
  } finally { await stop(); }
});

test('a refused campaigns list shows as blocked, not as no live streams', async () => {
  const { farmer, logs, stop } = setup({ listing: [event], refuse: true });
  await until(() => farmer.phase === 'blocked');
  assert.equal(farmer.campaignsRefused, true);
  assert.match(farmer.message, /integrity check/);
  assert.equal(farmer.dormant.size, 0);
  assert.equal(logs.filter((l) => /refused/.test(l.m)).length, 1);
  await stop();
});

test('farming resumes once Twitch sends the campaigns again', async () => {
  let refused = true;
  const { farmer, browser, logs, stop } = setup({ listing: [event], streams: () => (refused ? [] : [stream]), refuse: true });
  await until(() => farmer.phase === 'blocked');
  refused = false;
  browser.refuse = false;
  farmer.wake({ refresh: true });
  await until(() => farmer.phase === 'watching');
  assert.equal(farmer.campaignsRefused, false);
  assert.ok(logs.some((l) => /sending drop campaigns again/.test(l.m)));
  await stop();
});

test('Docker sign-in reopens the window until you are logged in, then farms', async () => {
  let loggedIn = false;
  let windows = 0;
  const { farmer, logs, stop } = setup({
    listing: [event],
    streams: [stream],
    prepare(browser) {
      browser.signsInItself = true;
      browser.isLoggedIn = async () => {
        if (browser.closed) throw new Error('closed');
        return loggedIn;
      };
      // The first window is closed without signing in; the second one signs in.
      browser.signIn = async () => {
        windows++;
        if (windows === 2) loggedIn = true;
        return { failed: false, errors: '' };
      };
    },
  });
  await until(() => farmer.phase === 'watching');
  assert.equal(windows, 2);
  assert.ok(logs.some((l) => /Opening the sign-in window again/.test(l.m)));
  assert.ok(logs.some((l) => l.m === 'Logged in.'));
  await stop();
});

test('while the list is refused, a game with nothing visible is not called eventless', async () => {
  // Another game's campaign is known (as from the inventory), but the full list is refused.
  const { farmer, stop } = setup({ listing: [other], refuse: true, prepare(browser) {
    const load = browser.loadCampaigns;
    browser.loadCampaigns = async () => {
      browser.refuse = false;
      await load();
      browser.refuse = true;
      await load();
    };
  } });
  await until(() => farmer.dormant.has('g1'));
  const { reason, nextCheckAt } = farmer.dormant.get('g1');
  assert.match(reason, /Can't see its campaigns/);
  assert.ok(nextCheckAt - Date.now() <= 30 * 60_000 + 1000);
  await stop();
});

function memKickstartState() {
  const map = {};
  return {
    getKickstartState: (id) => map[id] ?? {},
    markProbed: (id, now = Date.now()) => { (map[id] ??= {}).probedAt = now; },
    markAlerted: (id, now = Date.now()) => { (map[id] ??= {}).alertedAt = now; },
    snoozeGame: (id, days = 3, now = Date.now()) => { (map[id] ??= {}).snoozedUntil = now + days * 86_400_000; },
    markCompleted: (id, endAtMs, now = Date.now()) => { (map[id] ??= {}).completedUntil = Math.min(endAtMs, now + 14 * 86_400_000); },
    clearKickstartState: (id) => {
      if (!map[id]) return;
      delete map[id].probedAt;
      delete map[id].alertedAt;
      delete map[id].snoozedUntil;
    },
  };
}

test('when campaigns are refused and idle, probes live drops stream and auto-starts if inventory picks it up', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const autoStarted = [];
  const ks = memKickstartState();
  const { farmer, browser, stop } = setup({
    listing: [],
    streams: [stream],
    refuse: true,
    kickstartState: ks,
    onAutoStarted: (info) => autoStarted.push(info),
  });
  for (let i = 0; i < 30 && !farmer.probing; i++) await new Promise((r) => setImmediate(r));
  assert.equal(farmer.probing?.gameId, 'g1');
  assert.equal(farmer.phase, 'watching');

  // After 5 minutes, inventory sees the campaign started.
  browser.inventory = { data: { currentUser: { inventory: { dropCampaignsInProgress: [event] } } } };
  await advance(t, 6);
  assert.equal(farmer.probing, null);
  assert.equal(autoStarted.length, 1);
  assert.equal(autoStarted[0].gameId, 'g1');
  assert.equal(farmer.phase, 'watching');
  await stop();
});

test('when 10-minute probe fails, flags kickstart needed and deduplicates Discord alert for 72h', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const alerts = [];
  const ks = memKickstartState();
  const { farmer, stop } = setup({
    listing: [],
    streams: [stream],
    refuse: true,
    kickstartState: ks,
    onKickstartNeeded: (info) => alerts.push(info),
  });
  for (let i = 0; i < 30 && !farmer.probing; i++) await new Promise((r) => setImmediate(r));
  assert.equal(farmer.probing?.gameId, 'g1');

  // Inventory stays empty past the 10-minute probe window.
  await advance(t, 12);
  assert.equal(farmer.probing, null);
  assert.equal(farmer.watching, null);
  assert.equal(farmer.kickstarts.get('g1')?.streamer, 'streamer');
  assert.equal(alerts.length, 1);

  // Forced refresh 30 min later must not re-alert within 72h cooldown.
  t.mock.timers.tick(30 * 60_000);
  farmer.wake({ refresh: true });
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  assert.equal(alerts.length, 1);
  await stop();
});

test('when busy farming Game A, flags Game B for kickstart immediately without interrupting Game A', async () => {
  const alerts = [];
  const ks = memKickstartState();
  const campA = { ...other, id: 'cA', game: { id: 'A', displayName: 'Game A', __typename: 'Game' } };
  const { farmer, stop } = setup({
    listing: [],
    games: [{ id: 'A', name: 'Game A' }, { id: 'B', name: 'Game B' }],
    streams: (id) => [{ login: `${id.toLowerCase()}-streamer`, displayName: `${id} Streamer`, viewers: 100 }],
    refuse: true,
    kickstartState: ks,
    onKickstartNeeded: (info) => alerts.push(info),
    prepare(browser) {
      browser.inventory = { data: { currentUser: { inventory: { dropCampaignsInProgress: [campA] } } } };
    },
  });
  await until(() => farmer.phase === 'watching' && alerts.length === 1);
  assert.equal(farmer.watching.gameId, 'A');
  assert.equal(farmer.probing, null);
  assert.equal(farmer.kickstarts.get('B')?.streamer, 'b-streamer');
  assert.equal(alerts[0].gameId, 'B');
  await stop();
});

test('snoozeGame and completedUntil suppress kickstart alerts, and inventory recovery clears kickstart', async () => {
  const alerts = [];
  const ks = memKickstartState();
  ks.markCompleted('g2', Date.now() + 86_400_000);
  const { farmer, browser, stop } = setup({
    listing: [],
    games: [{ id: 'g1', name: 'Quiet Game' }, { id: 'g2', name: 'Done Game' }],
    streams: (id) => [{ login: `${id}-streamer`, displayName: `${id} Streamer`, viewers: 50 }],
    refuse: true,
    kickstartState: ks,
    onKickstartNeeded: (info) => alerts.push(info),
    prepare() {
      // Pre-mark g1 as recently probed so it goes straight to kickstart alert.
      ks.markProbed('g1');
    },
  });
  await until(() => farmer.kickstarts.has('g1'));
  assert.equal(farmer.kickstarts.has('g2'), false);
  assert.equal(alerts.length, 1);

  farmer.snoozeGame('g1');
  assert.equal(farmer.kickstarts.has('g1'), false);
  assert.ok(ks.getKickstartState('g1').snoozedUntil > Date.now());

  // Now simulate manual kickstart: campaign appears in inventory on refresh.
  browser.inventory = { data: { currentUser: { inventory: { dropCampaignsInProgress: [event] } } } };
  farmer.wake({ refresh: true });
  await until(() => farmer.phase === 'watching');
  assert.equal(ks.getKickstartState('g1').alertedAt, undefined);
  assert.equal(ks.getKickstartState('g1').snoozedUntil, undefined);
  await stop();
});

test('probing fails over to next stream if probed channel raids or switches game instead of looping', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const watched = [];
  let healthCalls = 0;
  const { farmer, stop } = setup({
    listing: [],
    streams: [
      { login: 'raider', displayName: 'Raider', viewers: 500 },
      { login: 'backup', displayName: 'Backup', viewers: 100 },
    ],
    refuse: true,
    kickstartState: memKickstartState(),
    prepare(browser) {
      browser.watch = async (login) => { watched.push(login); };
      browser.playerHealth = async () => {
        healthCalls++;
        if (healthCalls === 1) return { login: 'someoneelse', videoTime: 30, gameHref: null };
        return { login: 'backup', videoTime: healthCalls * 30, gameHref: null };
      };
    },
  });
  for (let i = 0; i < 30 && !farmer.probing; i++) await new Promise((r) => setImmediate(r));
  assert.equal(farmer.probing?.login, 'raider');
  await advance(t, 1);
  assert.equal(farmer.probing?.login, 'backup');
  assert.deepEqual(watched, ['raider', 'backup']);
  await stop();
});

test('when idle with 2 unstarted games, queues second game instead of immediately alerting Discord', async () => {
  const alerts = [];
  const { farmer, stop } = setup({
    listing: [],
    games: [{ id: 'A', name: 'Game A' }, { id: 'B', name: 'Game B' }],
    streams: (id) => [{ login: `${id.toLowerCase()}-streamer`, displayName: `${id} Streamer`, viewers: 100 }],
    refuse: true,
    kickstartState: memKickstartState(),
    onKickstartNeeded: (info) => alerts.push(info),
  });
  await until(() => farmer.probing?.gameId === 'A');
  assert.equal(alerts.length, 0);
  assert.equal(farmer.kickstarts.has('B'), false);
  await stop();
});

test('stale kickstart clears when unlinked active campaign appears or refusal lifts', async () => {
  const ks = memKickstartState();
  ks.markProbed('g1');
  const { farmer, browser, stop } = setup({
    listing: [],
    streams: [stream],
    refuse: true,
    kickstartState: ks,
  });
  await until(() => farmer.kickstarts.has('g1'));

  // User kickstarts g1, but game account is not linked.
  const unlinked = { ...event, self: { isAccountConnected: false } };
  browser.inventory = { data: { currentUser: { inventory: { dropCampaignsInProgress: [unlinked] } } } };
  farmer.wake({ refresh: true });
  await until(() => !farmer.kickstarts.has('g1'));
  assert.equal(farmer.kickstarts.has('g1'), false);

  // Refusal lifts completely: any remaining kickstart state clears.
  browser.inventory = null;
  browser.refuse = false;
  farmer.kickstarts.set('g1', { streamer: 'streamer', displayName: 'Streamer', viewers: 5, detectedAt: Date.now() });
  farmer.wake({ refresh: true });
  await until(() => !farmer.campaignsRefused);
  assert.equal(farmer.kickstarts.size, 0);
  await stop();
});

test('pausing during a 10-minute probe aborts the probe without firing a false kickstart alert', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const alerts = [];
  const ks = memKickstartState();
  const { farmer, stop } = setup({
    listing: [],
    streams: [stream],
    refuse: true,
    kickstartState: ks,
    onKickstartNeeded: (info) => alerts.push(info),
  });
  for (let i = 0; i < 30 && !farmer.probing; i++) await new Promise((r) => setImmediate(r));
  assert.equal(farmer.probing?.gameId, 'g1');

  farmer.setPaused(true);
  t.mock.timers.tick(15 * 60_000);
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  assert.equal(farmer.probing, null);
  assert.equal(alerts.length, 0);
  assert.equal(ks.getKickstartState('g1').probedAt, undefined);
  await stop();
});

for (const reason of ['raid', 'category switch', 'player error']) {
  test(`stops playback after ${reason} with no replacement, even if subsequently paused`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    let playing = false;
    const { farmer, stop } = setup({
      listing: [event], streams: [stream],
      prepare(browser) {
        browser.watch = async () => { playing = true; };
        browser.stopWatching = async () => { playing = false; };
        browser.playerHealth = async () => {
          browser.findStreams = async () => [];
          if (reason === 'player error') throw new Error('test player failure');
          return reason === 'raid' ? { login: 'other' } : { login: stream.login, gameHref: '/directory/category/other', gameText: 'Other' };
        };
      },
    });
    try {
      await new Promise((resolve) => setImmediate(resolve));
      assert.ok(playing);
      await advance(t, 0.5);
      assert.equal(playing, false);
      farmer.setPaused(true);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(farmer.phase, 'paused');
      assert.equal(playing, false);
    } finally { await stop(); }
  });
}

const publicEvent = { id: 'c1', gameId: 'g1', start: 0, end: Infinity, drops: [{ id: 'd', minutes: 60 }] };

test('a claimed reward in a still-listed campaign does not start another stream trial', async () => {
  const catalog = { listings: () => [{ ...publicEvent, drops: [{ id: 'd', minutes: 60, benefitIds: ['cap'] }] }] };
  const { farmer, calls, stop } = setup({ catalog, streams: [stream], prepare(browser) {
    browser.inventory = { currentUser: { inventory: { dropCampaignsInProgress: [], earnedDropRewards: {
      edges: [{ node: { status: 'CLAIMED', campaign: { id: 'c1' }, item: { id: 'cap' } } }],
    } } } };
  } });
  try {
    await until(() => farmer.phase === 'idle' || farmer.probing);
    assert.equal(calls.findStreams, 0);
    assert.equal(farmer.probing, null);
  } finally { await stop(); }
});

test('a failed inventory check during a trial does not trigger a verification alert or cooldown', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const ks = memKickstartState();
  const alerts = [];
  const { farmer, browser, stop } = setup({
    catalog: { listings: () => [publicEvent] }, streams: [stream], kickstartState: ks,
    onKickstartNeeded: info => alerts.push(info),
  });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(farmer.probing?.gameId, 'g1');
    browser.inventoryConfirmed = false;
    await advance(t, 11);
    assert.equal(farmer.inventoryError, true);
    assert.equal(farmer.kickstarts.size, 0);
    assert.equal(ks.getKickstartState('g1').probedAt, undefined);
    assert.deepEqual(alerts, []);
    browser.inventoryConfirmed = true;
    farmer.wake({ refresh: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(farmer.probing?.gameId, 'g1');
  } finally { await stop(); }
});

test('a listed game waits for its own trial before asking for manual verification', async () => {
  const ks = memKickstartState();
  const alerts = [];
  const { farmer, stop } = setup({
    catalog: { listings: () => [publicEvent] }, streams: [stream], kickstartState: ks,
    games: [{ id: 'other', name: 'Other' }, { id: 'g1', name: 'Quiet Game' }],
    prepare(browser) { browser.inventory = { currentUser: { inventory: { dropCampaignsInProgress: [other] } } }; },
    onKickstartNeeded: info => alerts.push(info.gameId),
  });
  try {
    await until(() => farmer.phase === 'watching');
    assert.equal(farmer.watching.gameId, 'other');
    assert.equal(farmer.kickstarts.has('g1'), false);
    assert.deepEqual(alerts, []);
    ks.markProbed('g1');
    farmer.wake({ refresh: true });
    await until(() => farmer.kickstarts.has('g1'));
    assert.deepEqual(alerts, ['g1']);
  } finally { await stop(); }
});

test('fully watched drops keep checking inventory until Twitch confirms the claim', async () => {
  const inventory = isClaimed => ({ ...event, timeBasedDrops: [
    { id: 'd', requiredMinutesWatched: 60, self: { currentMinutesWatched: 60, isClaimed } },
  ] });
  const { farmer, browser, stop } = setup({
    listing: [event], prepare(b) { b.inventory = inventory(false); },
  });
  try {
    await until(() => farmer.phase === 'dormant');
    const pending = farmer.dormant.get('g1');
    assert.equal(pending.reason, 'Awaiting claim confirmation');
    assert.ok(pending.nextCheckAt <= Date.now() + 5 * 60_000);
    browser.inventory = inventory(true);
    pending.nextCheckAt = Date.now() - 1;
    farmer.wake();
    await until(() => farmer.dormant.get('g1')?.reason === 'All drops earned');
  } finally { await stop(); }
});

test('a later reward does not delay a pending claim until its start date', async () => {
  const later = new Date(Date.now() + 3600000).toISOString();
  const { farmer, stop } = setup({ listing: [{ ...event, timeBasedDrops: [
    { id: 'ready', requiredMinutesWatched: 60, self: { currentMinutesWatched: 60 } },
    { id: 'later', requiredMinutesWatched: 30, startAt: later },
  ] }] });
  try {
    await until(() => farmer.phase === 'dormant');
    assert.equal(farmer.dormant.get('g1').reason, 'Awaiting claim confirmation');
    assert.ok(farmer.dormant.get('g1').nextCheckAt <= Date.now() + 5 * 60_000);
  } finally { await stop(); }
});

test('usable catalogue skips Twitch list on startup and refresh and still checks inventory', async () => {
  let checks = 0;
  let listings = [publicEvent];
  const { farmer, calls, stop } = setup({
    catalog: { listings: () => listings }, listing: [event], streams: [stream],
    prepare(browser) {
      browser.claimAll = async () => { checks++; return 0; };
    },
  });
  try {
    await until(() => farmer.phase === 'watching');
    assert.equal(calls.campaigns, 0);
    assert.equal(farmer.probing.gameId, 'g1');
    assert.equal(farmer.campaignsRefused, false);
    farmer.wake({ refresh: true });
    await until(() => checks === 2);
    assert.equal(calls.campaigns, 0);
    listings = [];
    farmer.wake({ refresh: true });
    await until(() => calls.campaigns === 1);
    listings = [publicEvent];
    farmer.wake({ refresh: true });
    await until(() => checks === 4);
    assert.equal(calls.campaigns, 1);
  } finally { await stop(); }
});

test('public upcoming, subscription-only and unrelated entries do not start a stream', async () => {
  const catalog = { listings: () => [
    { ...publicEvent, start: Date.now() + 60000 },
    { ...publicEvent, drops: [{ minutes: 0, subs: 1 }] },
    { ...publicEvent, gameId: 'other' },
  ] };
  const { farmer, calls, stop } = setup({ catalog, listing: [], streams: [stream] });
  try {
    await until(() => farmer.phase === 'idle' || farmer.phase === 'dormant');
    assert.equal(farmer.probing, null);
    assert.equal(calls.findStreams, 0);
    assert.equal(calls.campaigns, 0);
  } finally { await stop(); }
});

test('unconfirmed inventory does not advance the last successful check', async () => {
  const { farmer, browser, stop } = setup({
    listing: [event], streams: [stream],
    prepare(b) { b.inventoryConfirmed = false; },
  });
  try {
    await until(() => farmer.phase === 'watching');
    assert.equal(farmer.inventoryError, true);
    assert.equal(farmer.lastInventoryRefresh, 0);
    browser.inventoryConfirmed = true;
    farmer.wake({ refresh: true });
    await until(() => farmer.lastInventoryRefresh > 0);
    assert.equal(farmer.inventoryError, false);
  } finally { await stop(); }
});

test('a different campaign on the same game can start, respecting channel restrictions', async () => {
  const catalog = { listings: () => [{ ...publicEvent, id: 'new', restricted: true, channels: ['allowed'] }] };
  const ks = memKickstartState();
  ks.markCompleted('g1', Date.now() + 60_000);
  const completed = { ...event, timeBasedDrops: [{ id: 'done', requiredMinutesWatched: 1, self: { isClaimed: true } }] };
  const { farmer, stop } = setup({
    catalog, listing: [], kickstartState: ks, streams: [stream, { login: 'allowed', viewers: 2 }],
    prepare(browser) { browser.inventory = { data: { currentUser: { inventory: { dropCampaignsInProgress: [completed] } } } }; },
  });
  try {
    await until(() => farmer.phase === 'watching');
    assert.equal(farmer.probing.login, 'allowed');
  } finally { await stop(); }
});

test('Twitch fallback list navigation failure does not block inventory or playback', async () => {
  const { farmer, stop } = setup({
    catalog: { listings: () => [] }, listing: [], streams: [stream],
    prepare(browser) {
      browser.loadCampaigns = async () => { throw new Error('test network error'); };
      browser.inventory = { data: { currentUser: { inventory: { dropCampaignsInProgress: [event] } } } };
    },
  });
  try {
    await until(() => farmer.phase === 'watching');
    assert.equal(farmer.watching.gameId, 'g1');
    assert.ok(farmer.lastInventoryRefresh);
  } finally { await stop(); }
});

test('a click waits for confirmed inventory even when the drop lacks a watch requirement', async () => {
  const claims = [];
  const inventory = isClaimed => ({ ...event, timeBasedDrops: [
    { id: 'a', self: { currentMinutesWatched: 15, isClaimed } },
  ] });
  const { farmer, browser, stop, logs } = setup({
    listing: [event], streams: [stream], onClaim: d => claims.push(d.id),
    prepare(b) {
      b.inventory = inventory(false);
      b.claimAll = async () => { b.inventoryConfirmed = false; return 1; };
    },
  });
  try {
    await until(() => farmer.phase === 'watching');
    assert.deepEqual(claims, []);
    assert.equal(logs.some(l => l.level === 'success'), false);
    browser.inventory = inventory(true);
    browser.inventoryConfirmed = true;
    browser.claimAll = async () => 0;
    farmer.wake({ refresh: true });
    await until(() => farmer.lastInventoryRefresh > 0);
    assert.deepEqual(claims, ['a']);
  } finally { await stop(); }
});

test('a dormant game wakes when its first attainable reward opens', async (t) => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  const at = minutes => new Date(now + minutes * 60_000).toISOString();
  const listing = [{ ...event, timeBasedDrops: [
    { id: 'short', startAt: at(1), endAt: at(5), requiredMinutesWatched: 10 },
    { id: 'later', startAt: at(90), requiredMinutesWatched: 30 },
  ] }];
  const { farmer, calls, stop } = setup({ listing, streams: [stream] });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(farmer.phase, 'dormant');
    assert.match(farmer.dormant.get('g1').reason, /start|upcoming/i);
    assert.equal(farmer.dormant.get('g1').nextCheckAt, now + 90 * 60_000);
    await advance(t, 89);
    assert.equal(calls.findStreams, 0);
    await advance(t, 1);
    assert.equal(farmer.watching?.gameId, 'g1');
  } finally { await stop(); }
});

test('a public event with a later reward wakes a dormant game for a trial', async (t) => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  const catalog = { listings: () => [{ ...publicEvent, drops: [{ minutes: 10, start: now + 60000 }] }] };
  const { farmer, stop } = setup({ catalog, streams: [stream],
    prepare(browser) { browser.inventory = { campaigns: [other] }; } });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(farmer.phase, 'dormant');
    await advance(t, 1);
    assert.equal(farmer.probing?.gameId, 'g1');
  } finally { await stop(); }
});

test('an empty Twitch inventory does not postpone an imminent public reward until the next poll', async t => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  const catalog = { listings: () => [{ ...publicEvent, drops: [{ minutes: 10, start: now + 60000 }] }] };
  const { farmer, stop } = setup({ catalog, streams: [stream] });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(farmer.probing, null);
    await advance(t, 1);
    assert.equal(farmer.probing?.gameId, 'g1');
  } finally { await stop(); }
});
