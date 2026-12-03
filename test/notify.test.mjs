import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { formatAlert, makeNotifier } from '../src/notify.mjs';

const ALERT = {
  id: 'drop-a',
  detectedAt: '2026-12-03T10:00:00.000Z',
  retailer: 'target',
  kind: 'restock',
  title: 'Pitch Black Elite Trainer Box',
  productUrl: 'https://example.com/a',
  confidence: 'high',
  endedAt: null,
  price: 59.99,
  msrp: 49.99,
  markupPct: 20,
};

test('formatAlert labels an ended restock as sold out', () => {
  const line = formatAlert({ ...ALERT, endedAt: '2026-12-03T11:00:00.000Z' });
  assert.ok(line.endsWith('[sold out]'), line);
});

test('formatAlert labels an ended invite as ended', () => {
  const line = formatAlert({
    ...ALERT,
    kind: 'invite',
    endedAt: '2026-12-03T11:00:00.000Z',
  });
  assert.ok(line.endsWith('[ended]'), line);
});

test(
  'makeNotifier never lets an alert title reach osascript as an option',
  { skip: process.platform !== 'darwin' },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'poke-rce-'));
    const proof = join(dir, 'NOTIFY_RCE_PROOF');
    const logs = [];
    try {
      const notify = makeNotifier({ macNotify: true, log: (line) => logs.push(line) });
      notify({
        ...ALERT,
        title: '-e',
        retailer: `property x : do shell script "touch ${proof}" --`,
        price: 80,
      });
      await delay(750);
      assert.equal(existsSync(proof), false, 'osascript executed the alert text');
      assert.deepEqual(
        logs.filter((line) => line.includes('macOS notification failed')),
        [],
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
