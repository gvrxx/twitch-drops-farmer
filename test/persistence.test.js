import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { History } from '../src/history.js';

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-recovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function fixture(t, name) {
  const dir = directory(t);
  const file = path.join(dir, name + '.json');
  const warnings = [];
  const warn = msg => warnings.push(msg);
  const config = name === 'config';
  let open;
  if (config) {
    process.env.DATA_DIR = dir;
    const { loadConfig, saveConfig } = await import('../src/config.js?' + path.basename(dir));
    open = () => {
      const data = loadConfig(warn);
      return { data, save: () => saveConfig(data) };
    };
  } else {
    open = () => {
      const data = new History(file, warn);
      return { data, save: () => data.save() };
    };
  }
  const old = config
    ? { games: [{ id: '42', name: 'Example' }], autoClaim: false, extra: { keep: true } }
    : { claims: [{ at: 123, drop: 'Old' }], watch: { '42': { name: 'Example', minutes: 30 } } };
  return { dir, file, old, open, warnings };
}

for (const name of ['config', 'history']) {
  test(name + ': recover the previous valid version and preserve malformed data on shutdown', async t => {
    const { dir, file, open, old, warnings } = await fixture(t, name);
    fs.writeFileSync(file, JSON.stringify(old));
    const first = open();
    if (name === 'config') first.data.autoClaim = true;
    else first.data.watch['42'].minutes += 5;
    first.save();
    const damaged = '{"partial":';
    fs.writeFileSync(file, damaged);
    const recovered = open();
    recovered.save();
    const copy = fs.readdirSync(dir).find(f => f.startsWith(name + '.json.unreadable-'));
    assert.ok(copy);
    assert.equal(fs.readFileSync(path.join(dir, copy), 'utf8'), damaged);
    assert.ok(warnings.length);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (name === 'config') {
      assert.deepEqual(saved.games, old.games);
      assert.equal(saved.autoClaim, false);
      assert.deepEqual(saved.extra, old.extra);
    } else {
      assert.deepEqual(saved.claims, old.claims);
      assert.equal(saved.watch['42'].minutes, 30);
    }
  });

  test(name + ': a failed recovery copy prevents replacing the damaged file', async t => {
    const { file, open, warnings } = await fixture(t, name);
    fs.writeFileSync(file, 'null');
    t.mock.method(fs, 'copyFileSync', () => { throw new Error('disk full'); });
    const recovered = open();
    if (name === 'config') assert.throws(recovered.save);
    else recovered.save();
    assert.equal(fs.readFileSync(file, 'utf8'), 'null');
    assert.ok(warnings.length);
  });

  test(name + ': interrupted saves preserve the original and report the failure', async t => {
    const { file, old, open, warnings } = await fixture(t, name);
    fs.writeFileSync(file, JSON.stringify(old));
    const first = open();
    t.mock.method(fs, 'renameSync', () => { throw new Error('disk full'); });
    if (name === 'config') assert.throws(first.save);
    else first.save();
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), old);
    assert.ok(warnings.length);
  });
}

test('invalid game and watch records cannot crash startup or erase usable entries', async t => {
  const config = await fixture(t, 'config');
  fs.writeFileSync(config.file, JSON.stringify({ games: [null, ...config.old.games] }));
  assert.deepEqual(config.open().data.games, config.old.games);
  const history = await fixture(t, 'history');
  fs.writeFileSync(history.file, JSON.stringify({ watch: { bad: null, ...history.old.watch } }));
  assert.equal(history.open().data.snapshot().watchedMinutes, 30);
  assert.ok(config.warnings.length && history.warnings.length);
});
