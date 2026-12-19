import { expect, it } from 'vitest';
import { PauseGate } from '../lib/pause-gate';

const tick = () => new Promise((r) => setTimeout(r, 5));

it('lets work through while running', async () => {
  const gate = new PauseGate();
  await expect(gate.wait()).resolves.toBeUndefined();
});

it('holds work while paused and lets it go on resume', async () => {
  const gate = new PauseGate();
  gate.pause();
  let passed = 0;
  const a = gate.wait().then(() => passed++);
  const b = gate.wait().then(() => passed++);
  await tick();
  expect(passed).toBe(0);
  gate.resume();
  await Promise.all([a, b]);
  expect(passed).toBe(2);
  expect(gate.paused).toBe(false);
});

it('release() wakes waiters so they can stop, without resuming', async () => {
  const gate = new PauseGate();
  gate.pause();
  let cancelled = false;
  let passed = false;
  const w = gate.wait(() => cancelled).then(() => (passed = true));
  await tick();
  gate.release();
  await tick();
  expect(passed).toBe(false); // still paused, not cancelled: keeps waiting
  cancelled = true;
  gate.release();
  await w;
  expect(passed).toBe(true);
  expect(gate.paused).toBe(true);
});
