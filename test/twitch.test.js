import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../src/store.js';
import { TwitchBrowser } from '../src/twitch.js';

// An inventory page with Claim buttons; 'stuck' ones can't be clicked.
function inventory(kinds) {
  const logs = [];
  const buttons = kinds.map((kind) => ({ kind, tries: 0 }));
  const browser = new TwitchBrowser({ profileDir: 'unused', store: new Store(), log: (m) => logs.push(m) });
  browser.loadInventory = async () => {};
  const locator = (index) => ({
    first: () => locator(0),
    nth: (i) => locator(i),
    isVisible: async () => index < buttons.length,
    click: async () => {
      const button = buttons[index];
      button.tries++;
      if (button.kind === 'stuck') throw new Error('Timeout 5000ms exceeded');
      buttons.splice(index, 1);
    },
  });
  browser.helper = { getByRole: () => locator(0), waitForTimeout: async () => {} };
  return { browser, buttons, logs };
}

test('clicks that work are counted', async () => {
  const { browser } = inventory(['ok', 'ok']);
  assert.equal(await browser.claimAll(), 2);
});

test('a button that cannot be clicked is not counted, retried or allowed to block the rest', async () => {
  const { browser, buttons, logs } = inventory(['stuck', 'ok']);
  const stuck = buttons[0];
  assert.equal(await browser.claimAll(), 1);
  assert.equal(stuck.tries, 1);
  assert.equal(buttons.length, 1);
  assert.equal(logs.length, 1);
});
