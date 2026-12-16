import { SavedFile, isRecord } from './files.js';

const MAX_CLAIMS = 500;
const SAVE_EVERY_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const MAX_COMPLETED_DAYS = 14;

// Drops claimed and watch time per game, kept in history.json in the data
// folder so they survive restarts.
export class History {
  claims = []; // newest first: { at, gameId, game, campaign, drop, image }
  watch = {}; // gameId -> { name, minutes }
  kickstarts = {}; // gameId -> { alertedAt?, probedAt?, snoozedUntil?, completedUntil? }
  since = Date.now();
  #lastSave = 0;

  constructor(file, warn) {
    this.storage = new SavedFile(file, warn);
    const saved = this.storage.load(data => {
      let damaged = false;
      if (Object.hasOwn(data, 'claims')) {
        const claims = Array.isArray(data.claims) ? data.claims.filter(isRecord) : [];
        damaged = !Array.isArray(data.claims) || claims.length !== data.claims.length;
        data.claims = claims;
      }
      for (const key of ['watch', 'kickstarts']) {
        if (!Object.hasOwn(data, key)) continue;
        if (!isRecord(data[key])) {
          damaged = true;
          delete data[key];
          continue;
        }
        for (const [id, entry] of Object.entries(data[key])) {
          if (!isRecord(entry) || (key === 'watch' && !Number.isFinite(entry.minutes))) {
            damaged = true;
            delete data[key][id];
          }
        }
      }
      return damaged;
    });
    this.claims = (saved.claims ?? []).slice(0, MAX_CLAIMS);
    this.watch = saved.watch ?? {};
    this.kickstarts = saved.kickstarts ?? {};
    if (Number.isFinite(saved.since)) this.since = saved.since;
  }

  getKickstartState(gameId) {
    return this.kickstarts[gameId] ?? {};
  }

  markProbed(gameId, now = Date.now()) {
    (this.kickstarts[gameId] ??= {}).probedAt = now;
    this.save();
  }

  markAlerted(gameId, now = Date.now()) {
    (this.kickstarts[gameId] ??= {}).alertedAt = now;
    this.save();
  }

  snoozeGame(gameId, days = 3, now = Date.now()) {
    (this.kickstarts[gameId] ??= {}).snoozedUntil = now + days * DAY_MS;
    this.save();
  }

  markCompleted(gameId, endAtMs, now = Date.now()) {
    const cap = now + MAX_COMPLETED_DAYS * DAY_MS;
    const target = Number.isFinite(endAtMs) && endAtMs > now ? Math.min(endAtMs, cap) : now + 3 * DAY_MS;
    const prev = this.kickstarts[gameId]?.completedUntil ?? 0;
    (this.kickstarts[gameId] ??= {}).completedUntil = Math.max(prev, target);
    this.save();
  }

  clearKickstartState(gameId) {
    const entry = this.kickstarts[gameId];
    if (!entry) return;
    delete entry.probedAt;
    delete entry.alertedAt;
    delete entry.snoozedUntil;
    if (!Object.keys(entry).length) delete this.kickstarts[gameId];
    this.save();
  }

  addClaim(claim) {
    this.claims.unshift({ at: Date.now(), ...claim });
    this.claims.length = Math.min(this.claims.length, MAX_CLAIMS);
    this.save();
  }

  addWatch(gameId, name, minutes) {
    const entry = (this.watch[gameId] ??= { name, minutes: 0 });
    entry.name = name ?? entry.name;
    entry.minutes += minutes;
    // Watch time ticks every 30 seconds, so write it out now and then rather than each time.
    if (Date.now() - this.#lastSave > SAVE_EVERY_MS) this.save();
  }

  save() {
    this.#lastSave = Date.now();
    try {
      this.storage.save({ since: this.since, claims: this.claims, watch: this.watch, kickstarts: this.kickstarts });
    } catch {
      // The storage warning is visible in Activity. Keep farming with in-memory data.
    }
  }

  snapshot() {
    const watch = Object.entries(this.watch)
      .map(([gameId, w]) => ({ gameId, name: w.name, minutes: Math.round(w.minutes) }))
      .filter((w) => w.minutes > 0)
      .sort((a, b) => b.minutes - a.minutes);
    // Let each dashboard count its own local day, even on a different timezone
    // from Docker. Keep the larger claim records out of the event stream.
    const claimTimes = this.claims.map((c) => c.at).filter(Number.isFinite);
    const watchedMinutes = Math.round(Object.values(this.watch).reduce((n, w) => n + w.minutes, 0));
    return { since: this.since, claims: this.claims.slice(0, 50), claimCount: this.claims.length, claimTimes, watch, watchedMinutes };
  }
}
