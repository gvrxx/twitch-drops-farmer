import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../src/store.js';

const RUST = { id: '263490', displayName: 'Rust', __typename: 'Game' };

// Shapes follow Twitch's campaigns, campaign-details and current-session responses.
function seeded() {
  const store = new Store();
  store.ingest({
    data: {
      currentUser: {
        id: '1',
        login: 'me',
        displayName: 'Me',
        dropCampaigns: [
          { id: 'c1', name: 'Rust Drops', status: 'ACTIVE', startAt: '2026-01-01T00:00:00Z', endAt: '2099-01-01T00:00:00Z', game: RUST, self: { isAccountConnected: true }, __typename: 'DropCampaign' },
          { id: 'c2', name: 'Unlinked', status: 'ACTIVE', endAt: '2099-01-01T00:00:00Z', game: RUST, self: { isAccountConnected: false }, __typename: 'DropCampaign' },
          { id: 'c3', name: 'Old', status: 'EXPIRED', endAt: '2026-02-01T00:00:00Z', game: RUST, self: { isAccountConnected: true }, __typename: 'DropCampaign' },
        ],
      },
    },
  });
  store.ingest({
    data: {
      user: {
        dropCampaign: {
          id: 'c1',
          allow: { isEnabled: true, channels: [{ id: '9', name: 'GoodStreamer', __typename: 'Channel' }] },
          timeBasedDrops: [
            { id: 'd1', name: 'Hoodie', requiredMinutesWatched: 60, benefitEdges: [{ benefit: { name: 'Hoodie', imageAssetURL: 'https://x/y.png' } }], self: { currentMinutesWatched: 20, isClaimed: false }, __typename: 'TimeBasedDrop' },
            { id: 'd2', name: 'Cap', requiredMinutesWatched: 30, self: { currentMinutesWatched: 30, isClaimed: true }, __typename: 'TimeBasedDrop' },
          ],
          __typename: 'DropCampaign',
        },
      },
    },
  });
  return store;
}

test('reads campaigns, games and drops nested under currentUser', () => {
  const store = seeded();
  assert.equal(store.user.login, 'me');
  assert.equal(store.games.get('263490').name, 'Rust');
  assert.equal(store.campaigns.get('c1').gameId, '263490');
  assert.deepEqual(store.campaigns.get('c1').dropIds, ['d1', 'd2']);
  assert.equal(store.drops.get('d1').benefit, 'Hoodie');
});

test('switching Twitch accounts resets personal data before merging the new inventory', () => {
  const store = seeded();
  store.ingest({ __typename: 'UserDropReward', id: 'cap', lastAwardedAt: '2026-02-01T00:00:00Z' });
  const campaign = {
    id: 'c1', game: RUST, startAt: '2026-01-01T00:00:00Z',
    timeBasedDrops: [{ id: 'd2', requiredMinutesWatched: 30, benefitEdges: [{ benefit: { id: 'cap' } }],
      self: { currentMinutesWatched: 2, isClaimed: false } }],
  };
  store.ingest({ currentUser: { id: '2', inventory: { dropCampaignsInProgress: [campaign] } } });
  assert.equal(store.progressSum(RUST.id), 2);
  assert.equal(store.drops.get('d2').claimed, false);
  assert.equal(store.campaigns.get('c1').accountConnected, undefined);
  assert.equal(store.campaigns.has('c2'), false);
  assert.equal(store.drops.has('d1'), false);
  assert.equal(store.farmableCampaigns(RUST.id).length, 1);
  store.ingest({ currentUser: { id: '2', login: 'other' } });
  assert.equal(store.user.login, 'other');
  assert.equal(store.progressSum(RUST.id), 2);
});

test('only active, linked campaigns with unfinished drops are farmable', () => {
  const store = seeded();
  assert.deepEqual(store.farmableCampaigns('263490').map((c) => c.id), ['c1']);
  assert.deepEqual(store.pendingDrops(store.campaigns.get('c1')).map((d) => d.id), ['d1']);
});

test('campaigns with placeholder drops still count as farmable', () => {
  const store = new Store();
  store.ingest({
    data: {
      currentUser: {
        id: '1',
        login: 'me',
        dropCampaigns: [
          { id: 'c1', status: 'ACTIVE', endAt: '2099-01-01T00:00:00Z', game: RUST, self: { isAccountConnected: true }, timeBasedDrops: [{ id: 'd1', __typename: 'TimeBasedDrop' }], __typename: 'DropCampaign' },
        ],
      },
    },
  });
  assert.deepEqual(store.farmableCampaigns('263490').map((c) => c.id), ['c1']);
});

test('a remaining subscription-only badge cannot queue a completed watch campaign', () => {
  const store = new Store();
  store.ingest({ id: 'rustmas', game: RUST, timeBasedDrops: [
    { id: 'hammer', self: { isClaimed: true } }, { id: 'badge', requiredSubs: 1 },
  ] });
  assert.deepEqual(store.farmableCampaigns(RUST.id), []);
  assert.equal(store.dormantReason(RUST.id), 'Subscription required');
});

test('channel allow-lists are matched case-insensitively', () => {
  const store = seeded();
  const c1 = store.campaigns.get('c1');
  assert.ok(store.channelAllowed(c1, 'goodstreamer'));
  assert.ok(!store.channelAllowed(c1, 'someoneelse'));
});

test('current-session and websocket progress update the drop', () => {
  const store = seeded();
  store.ingest({ data: { currentUser: { id: '1', login: 'me', dropCurrentSession: { dropID: 'd1', currentMinutesWatched: 25, requiredMinutesWatched: 60 } } } });
  assert.equal(store.drops.get('d1').current, 25);
  store.applyProgress('d1', 26, 60);
  assert.equal(store.progressSum('263490'), 56);
});

test('drops that cannot finish before the campaign ends are not pending', () => {
  const store = seeded();
  const c1 = store.campaigns.get('c1');
  store.campaigns.delete('c2'); // isolate the linked campaign
  c1.endAt = new Date(Date.now() + 10 * 60_000).toISOString(); // 10 min left, 40 min needed
  assert.equal(store.pendingDrops(c1).length, 0);
  assert.equal(store.dormantReason(c1.gameId), 'Not enough time left');
  assert.equal(store.farmableCampaigns(c1.gameId).length, 0);
});

test('live streams from a drops directory listing are recorded', () => {
  const store = new Store();
  store.ingest({
    data: {
      game: {
        ...RUST,
        streams: {
          edges: [
            { node: { id: 's1', type: 'live', viewersCount: 42, broadcaster: { login: 'GoodStreamer', displayName: 'GoodStreamer' }, game: { id: '263490' }, __typename: 'Stream' } },
          ],
        },
      },
    },
  });
  assert.equal(store.streams.get('goodstreamer').viewers, 42);
});

test('category search results keep only the games section, in order', () => {
  const store = new Store();
  const game = (id, name) => ({ id, name, displayName: name, boxArtURL: `https://x/${id}.jpg`, __typename: 'Game' });
  store.ingest({
    data: {
      searchFor: {
        channels: { edges: [{ item: { login: 'someone', stream: { game: game('509658', 'Just Chatting') } } }], __typename: 'SearchForResultUsers' },
        games: { edges: [{ item: game('490744', 'Stardew Valley') }, { item: game('1390321140', 'Pico Valley') }], __typename: 'SearchForResultGames' },
      },
    },
  });
  assert.deepEqual(store.lastSearch.games.map((g) => g.name), ['Stardew Valley', 'Pico Valley']);
  assert.equal(store.games.get('490744').name, 'Stardew Valley');
});

// A finished campaign leaves the inventory's in-progress list; only the claimed
// rewards list (UserDropReward) says its drops were earned.
function finishedCampaign(rewards) {
  const store = new Store();
  store.ingest({
    data: {
      user: {
        dropCampaign: {
          id: 'e1', name: 'Done', status: 'ACTIVE', startAt: '2026-11-03T14:00:00Z', endAt: '2099-01-01T00:00:00Z',
          game: RUST, self: { isAccountConnected: true },
          timeBasedDrops: [
            { id: 'x1', name: 'Map', requiredMinutesWatched: 120, startAt: '2026-11-03T14:00:00Z', benefitEdges: [{ benefit: { id: 'b1', name: 'Map' } }], __typename: 'TimeBasedDrop' },
            { id: 'x2', name: 'Helmet', requiredMinutesWatched: 180, startAt: '2026-11-03T14:00:00Z', benefitEdges: [{ benefit: { id: 'b2', name: 'Helmet' } }], __typename: 'TimeBasedDrop' },
          ],
          __typename: 'DropCampaign',
        },
      },
    },
  });
  store.ingest({
    data: {
      currentUser: {
        inventory: {
          dropCampaignsInProgress: [],
          gameEventDropsConnection: { edges: rewards.map(([id, at]) => ({ node: { id, benefit: { id }, lastAwardedAt: at, __typename: 'UserDropReward' } })) },
        },
      },
    },
  });
  return store;
}

test('drops whose rewards are in the claimed list count as claimed after a restart', () => {
  const store = finishedCampaign([['b1', '2026-11-07T09:53:11Z'], ['b2', '2026-11-07T10:54:32Z']]);
  assert.ok(store.drops.get('x1').claimed && store.drops.get('x2').claimed);
  assert.deepEqual(store.farmableCampaigns('263490'), []);
  assert.equal(store.dormantReason('263490'), 'All drops earned');
});

test('finished watch time needs confirmation, including inventory rewards without a type name', () => {
  const store = finishedCampaign([]);
  store.applyProgress('x1', 120, 120);
  store.applyProgress('x2', 180, 180);
  const award = (id) => ({ id, lastAwardedAt: '2026-11-07T10:54:32Z' });
  store.ingest({ currentUser: { inventory: {
    dropCampaignsInProgress: [], gameEventDropsConnection: { edges: [{ node: award('b1') }] },
  } }, unrelated: award('b2') });
  assert.equal(store.drops.get('x1').claimed, true);
  assert.equal(store.drops.get('x2').claimed, false);
  store.ingest({ currentUser: { inventory: { gameEventDrops: [award('b2')] } } });
  assert.equal(store.drops.get('x2').claimed, true);
});

test('a reward awarded before the drop started does not count as claimed', () => {
  const store = finishedCampaign([['b1', '2026-10-01T00:00:00Z'], ['b2', '2026-11-07T10:54:32Z']]);
  assert.equal(store.drops.get('x1').claimed, false);
  assert.equal(store.drops.get('x2').claimed, true);
  assert.equal(store.farmableCampaigns('263490').length, 1);
});

test('earned reward confirmations resolve finished drops for the matching account and campaign', () => {
  const store = finishedCampaign([]);
  store.applyProgress('x1', 120, 120);
  store.applyProgress('x2', 180, 180);
  assert.equal(store.dormantReason(RUST.id), 'Awaiting claim confirmation');
  const award = (itemId, campaignId, status = 'CLAIMED') => ({
    node: { id: 'award-' + itemId, item: { id: itemId }, campaign: { id: campaignId }, status },
  });
  const inventory = (id, edges) => ({ data: { currentUser: { id, inventory: {
    dropCampaignsInProgress: [], earnedDropRewards: { edges },
  } } } });
  store.ingest(inventory('alice', [
    award('b1', 'e1'), award('b2', 'other'), award('b2', 'e1', 'EARNED'),
  ]));
  assert.equal(store.drops.get('x1').claimed, true);
  assert.equal(store.drops.get('x2').claimed, false);
  store.ingest(inventory('alice', [award('b2', 'e1')]));
  assert.equal(store.dormantReason(RUST.id), 'All drops earned');

  store.ingest(inventory('bob', []));
  store.ingest({ id: 'e1', game: RUST, timeBasedDrops: [
    { id: 'x1', requiredMinutesWatched: 120, benefitEdges: [{ benefit: { id: 'b1' } }] },
  ] });
  assert.equal(store.drops.get('x1').claimed, false);
});

test('earned rewards cannot distinguish tiers with the same benefit', () => {
  const store = new Store();
  const tier = (id, isClaimed) => ({
    id, requiredMinutesWatched: 120, self: { currentMinutesWatched: 120, isClaimed },
    benefitEdges: [{ benefit: { id: 'shared-benefit' } }],
  });
  store.ingest({ currentUser: { id: 'alice', inventory: {
    dropCampaignsInProgress: [{ id: 'e1', game: RUST, timeBasedDrops: [tier('first', true), tier('second', false)] }],
    earnedDropRewards: { edges: [{ node: { id: 'shared-benefit', status: 'CLAIMED', campaign: { id: 'e1' } } }] },
  } } });
  assert.equal(store.drops.get('first').claimed, true);
  assert.equal(store.drops.get('second').claimed, false);
  assert.equal(store.dormantReason(RUST.id), 'Awaiting claim confirmation');
});

test("Twitch's integrity refusal of the campaigns list is recorded", () => {
  const store = new Store();
  const since = Date.now();
  store.ingest([{ errors: [{ message: 'failed integrity check', path: ['currentUser', 'dropCampaigns'], extensions: { code: 'IntegrityCheckFailed' } }], data: { currentUser: { dropCampaigns: null } } }]);
  assert.equal(store.campaignsRefusedSince(since), true);
  assert.equal(store.campaignsRefusedSince(Date.now() + 1), false);
});

test('an integrity refusal of something else does not count', () => {
  const store = new Store();
  store.ingest({ errors: [{ path: ['progress'], extensions: { code: 'IntegrityCheckFailed' } }] });
  assert.equal(store.campaignsRefusedSince(0), false);
});

test('seedGames populates store.games from config without overwriting richer entries', () => {
  const store = new Store();
  store.ingest({ data: { game: { ...RUST, slug: 'rust' } } });
  store.seedGames([
    { id: '263490', name: 'Rust' },
    { id: '999', name: 'Elden Ring', boxArtURL: 'https://static-cdn.jtvnw.net/999.jpg' },
  ]);
  assert.equal(store.games.get('263490').slug, 'rust');
  assert.equal(store.games.get('999').name, 'Elden Ring');
  assert.equal(store.games.get('999').boxArtURL, 'https://static-cdn.jtvnw.net/999.jpg');
});

test('sidebar followed streams outside Game.streams do not pollute directory streams', () => {
  const store = new Store();
  store.ingest({
    data: {
      currentUser: {
        followedLiveUsers: {
          edges: [
            { node: { stream: { id: 'side1', type: 'live', viewersCount: 999, broadcaster: { login: 'SidebarFriend', displayName: 'SidebarFriend' }, game: { id: '263490' }, __typename: 'Stream' } } },
          ],
        },
      },
    },
  });
  assert.equal(store.streams.size, 0);
});

test('only inventory results count as successful reads, including empty results', () => {
  const store = seeded();
  store.ingest({ data: { currentUser: { inventory: null } } });
  assert.equal(store.inventoryReads, 0);
  store.ingest({ data: { currentUser: { inventory: { dropCampaignsInProgress: [] } } } });
  assert.equal(store.inventoryReads, 1);
});

// The inventory's view of one drop.
const observed = (self) => ({ id: 'd9', requiredMinutesWatched: 60, self, __typename: 'TimeBasedDrop' });

test('older inventory data does not roll back live progress', () => {
  const store = new Store();
  store.ingest(observed({ currentMinutesWatched: 10 }));
  store.applyProgress('d9', 25, 60);
  store.ingest(observed({ currentMinutesWatched: 12 }));
  assert.equal(store.drops.get('d9').current, 25);
  // The instance id appearing for the first time is not a new instance.
  store.ingest(observed({ currentMinutesWatched: 12, dropInstanceID: 'a' }));
  assert.equal(store.drops.get('d9').current, 25);
});

test('a new drop instance may start again from lower progress', () => {
  const store = new Store();
  store.ingest(observed({ currentMinutesWatched: 60, dropInstanceID: 'a', isClaimed: true }));
  store.ingest(observed({ currentMinutesWatched: 5, dropInstanceID: 'b', isClaimed: false }));
  assert.equal(store.drops.get('d9').current, 5);
  assert.equal(store.drops.get('d9').claimed, false);
});

test('a different instance with omitted counters cannot inherit an old completion', () => {
  const store = new Store();
  store.ingest(observed({ currentMinutesWatched: 60, dropInstanceID: 'a', isClaimed: true }));
  store.ingest(observed({ dropInstanceID: 'b' }));
  assert.equal(store.drops.get('d9').current, 0);
  assert.equal(store.drops.get('d9').claimed, false);
});

test('stale claim flags do not undo confirmation on the same instance', () => {
  const store = new Store();
  store.ingest(observed({ dropInstanceID: 'a', isClaimed: true }));
  store.ingest(observed({ isClaimed: false }));
  assert.equal(store.drops.get('d9').claimed, true);
});

test('future drops, including placeholders, wait for their own window', () => {
  const store = new Store();
  const now = Date.now(), start = now + 90 * 60_000;
  const startAt = new Date(start).toISOString();
  const drops = [{ id: 'later', startAt, requiredMinutesWatched: 15 }, { id: 'unknown', startAt }];
  const campaign = { id: 'c', game: RUST, timeBasedDrops: drops };
  store.ingest(campaign);
  assert.equal(store.farmableCampaigns(RUST.id, now).length, 0);
  assert.equal(store.farmableCampaigns(RUST.id, start).length, 1);
  store.ingest({ ...campaign, timeBasedDrops: [...drops, { id: 'now', requiredMinutesWatched: 30 }] });
  assert.deepEqual(store.pendingDrops(store.campaigns.get('c'), now).map(d => d.id), ['now']);
});

test('matching public reward windows fill missing times but never override Twitch dates', () => {
  const store = new Store();
  const now = Date.now();
  const campaign = { id: 'c', game: RUST, timeBasedDrops: [{ id: 'item', requiredMinutesWatched: 10 }] };
  store.ingest(campaign);
  store.setListings([{ id: 'c', gameId: RUST.id, start: now - 1000, end: now + 7200000,
    drops: [{ id: 'item', start: now + 3600000, end: now + 5400000 }] }]);
  assert.equal(store.farmableCampaigns(RUST.id, now).length, 0);
  assert.equal(store.farmableCampaigns(RUST.id, now + 3600000).length, 1);
  assert.equal(store.farmableCampaigns(RUST.id, now + 5100000).length, 0);
  store.ingest({ ...campaign, timeBasedDrops: [{ id: 'item', startAt: new Date(now).toISOString() }] });
  assert.equal(store.farmableCampaigns(RUST.id, now).length, 1);
});

test('a campaign without Twitch drop details waits when all listed rewards are future', () => {
  const store = new Store();
  const now = Date.now();
  store.ingest({ id: 'opaque', game: RUST, __typename: 'DropCampaign' });
  store.setListings([{ id: 'opaque', gameId: RUST.id, start: now - 1000, end: now + 7200000,
    drops: [{ id: 'item', start: now + 3600000, end: now + 5400000, minutes: 10 }] }]);
  assert.equal(store.farmableCampaigns(RUST.id, now).length, 0);
  assert.equal(store.nextDropStart(RUST.id, now), now + 3600000);
  assert.equal(store.farmableCampaigns(RUST.id, now + 3600000).length, 1);
  assert.equal(store.drops.size, 0);
});
