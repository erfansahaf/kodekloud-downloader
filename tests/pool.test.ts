import { expect, it } from 'vitest';
import { runPool } from '../lib/pool';

it('runs every item with bounded concurrency', async () => {
  let inFlight = 0;
  let peak = 0;
  const seen: number[] = [];
  await runPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    seen.push(n);
    inFlight--;
  });
  expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(peak).toBe(3);
});

it('stops picking up new items once asked to', async () => {
  const seen: number[] = [];
  await runPool([1, 2, 3, 4, 5], 1, async (n) => void seen.push(n), () => seen.length >= 2);
  expect(seen).toEqual([1, 2]);
});
