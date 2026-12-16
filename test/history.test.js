import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { History } from '../src/history.js';

test('claims and watch time survive a restart', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'drops-history-')), 'history.json');
  const first = new History(file);
  first.addClaim({ gameId: 'g1', game: 'Enshrouded', campaign: 'Artificer', drop: 'Star Map' });
  first.addWatch('g1', 'Enshrouded', 90);
  first.addWatch('g1', 'Enshrouded', 0.5);
  first.save();

  const snap = new History(file).snapshot();
  assert.equal(snap.claims[0].drop, 'Star Map');
  assert.deepEqual(snap.watch, [{ gameId: 'g1', name: 'Enshrouded', minutes: 91 }]);
});

test('an unreadable history file starts fresh', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'drops-history-')), 'history.json');
  fs.writeFileSync(file, '{not json');
  const snap = new History(file).snapshot();
  assert.deepEqual(snap.claims, []);
  assert.deepEqual(snap.watch, []);
});

test('summary counts beyond the 50 visible claims and rounds watch time once', () => {
  const history = new History(path.join(os.tmpdir(), 'drops-preview-' + process.pid, 'history.json'));
  history.claims = Array.from({ length: 60 }, (_, i) => ({ at: Date.now() - i * 1000 }));
  history.watch = { a: { minutes: 0.6 }, b: { minutes: 1.6 } };
  const snapshot = history.snapshot();
  assert.equal(snapshot.claims.length, 50);
  assert.equal(snapshot.claimTimes.length, 60);
  assert.equal(snapshot.watchedMinutes, 2);
});

test('kickstart probe, alert, snooze, and completed timestamps persist across restarts', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'drops-history-')), 'history.json');
  const now = 1_700_000_000_000;
  const first = new History(file);
  first.markProbed('g1', now);
  first.markAlerted('g1', now + 1000);
  first.snoozeGame('g2', 3, now);
  // 30-day endAt should be capped to 14 days from now.
  first.markCompleted('g3', now + 30 * 86_400_000, now);

  const reloaded = new History(file);
  assert.equal(reloaded.getKickstartState('g1').probedAt, now);
  assert.equal(reloaded.getKickstartState('g1').alertedAt, now + 1000);
  assert.equal(reloaded.getKickstartState('g2').snoozedUntil, now + 3 * 86_400_000);
  assert.equal(reloaded.getKickstartState('g3').completedUntil, now + 14 * 86_400_000);

  reloaded.markCompleted('g1', now + 2 * 86_400_000, now);
  reloaded.clearKickstartState('g1');
  const cleared = new History(file).getKickstartState('g1');
  assert.equal(cleared.probedAt, undefined);
  assert.equal(cleared.alertedAt, undefined);
  assert.equal(cleared.snoozedUntil, undefined);
  assert.equal(cleared.completedUntil, now + 2 * 86_400_000);
});
