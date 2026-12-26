import fs from 'node:fs';
import path from 'node:path';

const URL = 'https://dropsalerts.com/api/twitch/drops';
const MINUTE = 60_000;
const INTERVAL = 5 * MINUTE;
const MAX_AGE = 24 * 60 * MINUTE;
const HISTORY_AGE = 7 * MAX_AGE;
const MANUAL_DELAY = 30_000;
const MAX_BYTES = 10 * 1024 * 1024;
const validId = (id) => typeof id === 'string' && /^[\w-]{1,100}$/.test(id);
const label = (s) => typeof s === 'string' ? s.trim().slice(0, 180) : '';
const image = (s) => typeof s === 'string' && s.startsWith('https://static-cdn.jtvnw.net/') && s.length < 1024 ? s : undefined;
const count = (n) => Number.isSafeInteger(n) && n > 0 ? n : 0;

// Public listings are hints. Never ingest this response into the Twitch Store,
// even if the provider adds fields resembling account or progress data.
export function parseCatalog(feed) {
  if (!Array.isArray(feed?.games)) throw new Error('Missing games');
  const unique = new Map();
  for (const g of feed.games) {
    if (typeof g?.gameId !== 'string' || !/^\d{1,20}$/.test(g.gameId) || !label(g.gameDisplayName) || !Array.isArray(g.rewards)) continue;
    for (const c of g.rewards) {
      if (!validId(c?.id) || !label(c.name) || c.game?.id !== g.gameId) continue;
      const start = Date.parse(c.startAt), end = Date.parse(c.endAt);
      if (!(start < end) || !Array.isArray(c.timeBasedDrops)) continue;
      const seen = new Set();
      const drops = c.timeBasedDrops.flatMap((d) => {
        if (!d || typeof d !== 'object') return [];
        const id = validId(d.id) ? d.id : undefined;
        if (id && seen.has(id)) return [];
        if (id) seen.add(id);
        const benefit = d?.benefitEdges?.[0]?.benefit;
        const ids = Array.isArray(d.benefitEdges) ? d.benefitEdges.map(e => e?.benefit?.id) : [];
        const name = label(benefit?.name) || label(d?.name);
        return name ? [{
          id, name, image: image(benefit?.imageAssetURL),
          benefitIds: ids.length && ids.every(validId) ? ids : undefined,
          minutes: count(d.requiredMinutesWatched), subs: count(d.requiredSubs),
          start: Date.parse(d.startAt) || start, end: Date.parse(d.endAt) || end,
        }] : [];
      });
      const channels = Array.isArray(c.allow?.channels) ? c.allow.channels
        .map((ch) => label(ch?.name ?? ch?.login).toLowerCase()).filter((login) => /^[a-z0-9_]{1,50}$/.test(login)) : [];
      unique.set(c.id, {
        id: c.id, name: label(c.name), gameId: g.gameId, gameName: label(g.gameDisplayName),
        boxArtURL: image(g.gameBoxArtURL), start, end, restricted: c.allow?.isEnabled === true, channels, drops,
      });
    }
  }
  if (!unique.size) throw new Error('No valid campaigns');
  return [...unique.values()].sort((a, b) => a.start - b.start);
}

async function readFeed(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('Feed is too large');
    chunks.push(chunk);
  }
  const { games, refreshedAt } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return { games, refreshedAt };
}

export class Catalog {
  entries = [];
  checkedAt = 0;
  nextCheck = 0;
  unavailable = false;
  #feed;
  #seen = new Map();
  #busy = false;
  #discoveries = [];
  #checks = [];
  #manualAt = 0;

  constructor({ file, log, fetchImpl = fetch, now = Date.now }) {
    Object.assign(this, { file, log, fetchImpl, now });
    try {
      const cache = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(cache.discoveries)) {
        this.#discoveries = cache.discoveries.filter((c) => validId(c?.id) && label(c.name)
          && label(c.gameName) && Number.isFinite(c.at) && c.at <= now() && now() - c.at < HISTORY_AGE);
      }
      if (Array.isArray(cache.checks)) {
        this.#checks = cache.checks.filter((c) => Number.isFinite(c?.at) && c.at <= now()).slice(0, 12);
        const last = this.#checks[0];
        this.unavailable = last?.failed === true;
        if (last?.manual) this.#manualAt = last.at + MANUAL_DELAY;
        // A provider deadline can outlive the cached listings, even on first load.
        if (last && Number.isFinite(cache.nextCheck)) this.nextCheck = cache.nextCheck;
        if (last && Number.isFinite(cache.manualAt)) this.#manualAt = Math.max(this.#manualAt, cache.manualAt);
      }
      if (!Number.isFinite(cache.checkedAt) || cache.checkedAt > now() || now() - cache.checkedAt > MAX_AGE) return;
      const entries = parseCatalog(cache.feed);
      this.#seen = new Map(cache.seen);
      this.#feed = cache.feed;
      this.entries = entries;
      this.checkedAt = cache.checkedAt;
      this.nextCheck = Math.max(this.nextCheck, this.checkedAt + INTERVAL);
    } catch (err) {
      if (err.code !== 'ENOENT') log('Ignoring unreadable DropsAlerts cache.', 'warn');
    }
  }

  status() {
    const age = this.now() - this.checkedAt;
    if (!this.checkedAt) return this.unavailable ? 'unavailable' : 'loading';
    if (age > MAX_AGE || !this.listings().length) return 'unavailable';
    return this.unavailable || age > 2 * INTERVAL ? 'cached' : 'ready';
  }

  listings(now = this.now()) {
    if (!this.checkedAt || now - this.checkedAt > MAX_AGE) return [];
    return this.entries.filter((c) => c.end > now);
  }

  snapshot() {
    const now = this.now();
    const entries = this.listings(now);
    const active = entries.filter((c) => c.start <= now).length;
    return {
      status: this.status(), checkedAt: this.checkedAt, nextCheck: this.nextCheck, serverTime: now,
      manualAt: this.#manualAt, checking: this.#busy, active, upcoming: entries.length - active,
      discoveries: this.#discoveries.filter((c) => now - c.at < HISTORY_AGE), checks: this.#checks,
    };
  }

  // Fetch one anonymous, global feed. No Twitch session, game list or user ID leaves the app.
  async refresh({ manual = false } = {}) {
    const now = this.now();
    if (manual && this.#busy) throw new Error('A DropsAlerts check is already in progress.');
    if (manual && now < this.#manualAt) throw new Error('Please wait before refreshing DropsAlerts again.');
    if (this.#busy || (!manual && now < this.nextCheck)) return [];
    this.#busy = true;
    this.nextCheck = now + INTERVAL;
    if (manual) this.#manualAt = now + MANUAL_DELAY;
    const record = (result) => {
      this.#checks = [{ at: now, manual, ...result }, ...this.#checks].slice(0, 12);
    };
    try {
      const response = await this.fetchImpl(URL, { redirect: 'error', signal: AbortSignal.timeout(12_000) });
      if (!response.ok) {
        const retry = response.headers.get('retry-after');
        if (retry) {
          const until = /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry);
          if (Number.isFinite(until)) {
            this.nextCheck = Math.max(this.nextCheck, until);
            this.#manualAt = Math.max(this.#manualAt, until);
          }
        }
        if (response.status === 429) this.#manualAt = Math.max(this.#manualAt, this.nextCheck);
        throw new Error('HTTP ' + response.status);
      }
      const feed = await readFeed(response);
      const entries = parseCatalog(feed);
      const refreshed = Date.parse(feed.refreshedAt);
      if (refreshed < now - MAX_AGE || !entries.some((c) => c.end > now)) throw new Error('Outdated feed');
      const active = entries.filter((c) => c.start <= now && now < c.end);
      // The first successful scan is a baseline. Remember IDs through temporary omissions.
      const added = this.checkedAt && now - this.checkedAt <= MAX_AGE ? active.filter((c) => !this.#seen.has(c.id)) : [];
      this.#discoveries = [
        ...added.map(({ id, gameName, name }) => ({ id, gameName, name, at: now })),
        ...this.#discoveries.filter((c) => now - c.at < HISTORY_AGE),
      ];
      record({ added: added.length });
      for (const [id, end] of this.#seen) if (end <= now) this.#seen.delete(id);
      for (const c of active) this.#seen.set(c.id, c.end);
      if (!this.checkedAt || this.unavailable) this.log(`DropsAlerts loaded ${active.length} active campaigns.`);
      this.entries = entries;
      this.checkedAt = now;
      this.unavailable = false;
      this.#feed = feed;
      return added;
    } catch (err) {
      record({ failed: true });
      if (!this.unavailable) this.log(`DropsAlerts unavailable (${err.message}). Twitch inventory checks continue.`, 'warn');
      this.unavailable = true;
      return [];
    } finally {
      this.#busy = false;
      // Persist failed attempts too, without advancing the last successful scan.
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(this.file + '.tmp', JSON.stringify({
          checkedAt: this.checkedAt, feed: this.#feed, seen: [...this.#seen],
          discoveries: this.#discoveries, checks: this.#checks,
          nextCheck: this.nextCheck, manualAt: this.#manualAt,
        }));
        fs.renameSync(this.file + '.tmp', this.file);
      } catch {
        this.log('Could not save DropsAlerts cache. Using the in-memory list.', 'warn');
      }
    }
  }
}

// Earliest feasible public watch window, without assuming any personal progress.
export function publicWatchFrom(c, now) {
  let next = Infinity;
  for (const d of c.drops) {
    if (d.claimed) continue;
    const from = Math.max(now, c.start, d.start ?? c.start);
    if (!d.subs && d.minutes > 0 && Math.min(d.end ?? c.end, c.end) - from >= d.minutes * MINUTE) {
      next = Math.min(next, from);
    }
  }
  return next;
}

// Keep the catalogue's reward order. Only an exact ID match can carry personal
// progress. Unmatched public requirements must never appear as claimable drops.
export function mergeDrops(listing, inventory) {
  if (!listing) return inventory;
  const remaining = new Map(inventory.map((drop) => [drop.id, drop]));
  const drops = listing.drops.map((reward) => {
    const personal = reward.id && remaining.get(reward.id);
    if (!personal) return reward.claimed ? { ...reward, required: reward.minutes } : { ...reward, publicOnly: true };
    remaining.delete(reward.id);
    return {
      ...personal,
      name: personal.name || reward.name,
      image: personal.image || reward.image,
      required: personal.required ?? reward.minutes,
      subs: personal.subs ?? reward.subs,
    };
  });
  return [...drops, ...remaining.values()];
}

// A matching listing is rendered in the inventory row instead of a second row.
export function groupListings(entries, store, now) {
  const groups = new Map();
  for (const c of entries) {
    const known = store.campaigns.get(c.id);
    if (known?.gameId === c.gameId && (store.isActive(known, now) || ['EXPIRED', 'DISABLED'].includes(known.status))) continue;
    if (!groups.has(c.gameId)) groups.set(c.gameId, []);
    groups.get(c.gameId).push(c);
  }
  return groups;
}
