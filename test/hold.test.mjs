import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyHold, HOLD_STATE, queuePosition } from '../src/hold.mjs';
import { runHold } from '../src/hold-cli.mjs';

function signals(overrides = {}) {
  return {
    url: 'https://www.pokemoncenter.com/product/10-10448-121',
    title: 'Pokemon Center',
    textLength: 1200,
    text: '',
    buttons: [],
    hasCaptcha: false,
    jsonLdBlocks: 1,
    ...overrides,
  };
}

test('classifyHold reads a waiting room as queued', () => {
  const result = classifyHold(
    signals({ text: 'You are in line. Position 4821. Estimated wait: 12 minutes.' }),
  );
  assert.equal(result.state, HOLD_STATE.QUEUED);
  assert.equal(result.position, 4821);
});

test('classifyHold reads a queue without a position', () => {
  const result = classifyHold(signals({ text: 'Please wait while we hold your spot.' }));
  assert.equal(result.state, HOLD_STATE.QUEUED);
  assert.equal(result.position, null);
});

test('classifyHold reads a buy box as admitted', () => {
  const result = classifyHold(signals({ buttons: ['Add to Cart'] }));
  assert.equal(result.state, HOLD_STATE.ADMITTED);
  assert.match(result.evidence, /add to cart/);
});

test('classifyHold reads sold out as admitted, not queued', () => {
  const result = classifyHold(signals({ text: 'This item is sold out.' }));
  assert.equal(result.state, HOLD_STATE.ADMITTED);
});

test('classifyHold prefers the queue over a stray buy-box string', () => {
  const result = classifyHold(signals({ text: 'You are in line', buttons: ['Add to Cart'] }));
  assert.equal(result.state, HOLD_STATE.QUEUED);
});

test('classifyHold reads a captcha iframe as a challenge', () => {
  const result = classifyHold(signals({ hasCaptcha: true }));
  assert.equal(result.state, HOLD_STATE.CHALLENGE);
});

test('classifyHold reads a stub page as a challenge', () => {
  const result = classifyHold(signals({ textLength: 12, title: 'pokemoncenter.com' }));
  assert.equal(result.state, HOLD_STATE.CHALLENGE);
});

test('classifyHold reads a delisted page as unavailable', () => {
  const result = classifyHold(signals({ text: 'This product is not available in your region.' }));
  assert.equal(result.state, HOLD_STATE.UNAVAILABLE);
});

test('classifyHold reports unknown when the page carries no marker', () => {
  const result = classifyHold(signals({ text: 'Welcome to our store.' }));
  assert.equal(result.state, HOLD_STATE.UNKNOWN);
});

test('classifyHold tolerates missing signals', () => {
  assert.equal(classifyHold(null).state, HOLD_STATE.UNKNOWN);
  assert.equal(classifyHold({}).state, HOLD_STATE.UNKNOWN);
});

test('queuePosition reads the three shapes the retailers use', () => {
  assert.equal(queuePosition({ text: 'Position #1204' }), 1204);
  assert.equal(queuePosition({ text: '#842 in line' }), 842);
  assert.equal(queuePosition({ text: '3,400 people ahead of you' }), 3400);
  assert.equal(queuePosition({ text: 'no numbers here' }), null);
});

test('runHold logs one line per state change and stops on admission', async () => {
  const script = [
    signals({ text: 'You are in line. Position 900.' }),
    signals({ text: 'You are in line. Position 40.' }),
    signals({ buttons: ['Add to Cart'] }),
  ];
  const logs = [];
  const transitions = [];
  const stopped = [];

  const result = await runHold({
    holdId: 'pc',
    url: 'https://example.com/product',
    start: async () => script[0],
    poll: async () => script.shift() ?? script.at(-1),
    stop: async (id) => stopped.push(id),
    onTransition: async ({ current }) => transitions.push(current.state),
    pollMs: 0,
    iterations: 10,
    sleep: async () => {},
    log: (message) => logs.push(message),
  });

  assert.equal(result.state, HOLD_STATE.ADMITTED);
  assert.deepEqual(transitions, [HOLD_STATE.QUEUED, HOLD_STATE.ADMITTED]);
  assert.deepEqual(stopped, ['pc']);
  assert.equal(logs.filter((l) => l.includes('QUEUED')).length, 1);
});

test('runHold stops the hold even when polling throws', async () => {
  const stopped = [];
  await assert.rejects(
    runHold({
      holdId: 'pc',
      url: 'https://example.com/product',
      start: async () => signals({ text: 'You are in line' }),
      poll: async () => {
        throw new Error('page closed');
      },
      stop: async (id) => stopped.push(id),
      pollMs: 0,
      iterations: 5,
      sleep: async () => {},
      log: () => {},
    }),
    /page closed/,
  );
  assert.deepEqual(stopped, ['pc']);
});
