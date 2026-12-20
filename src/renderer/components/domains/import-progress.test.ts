import { it, expect } from 'vitest';
import { importProgress } from './import-progress';
it('keeps the original import and counts confirmed chunks once after retry', async () => {
  const p = importProgress<number, number>([1, 2, 3, 4, 5], 'a', 2);
  const calls: unknown[] = [];
  let fail = true;
  const send = async (chunk: number[], id: string, offset: number) => {
    calls.push([chunk, id, offset]);
    if (offset === 2 && fail) {
      fail = false;
      throw Error('unconfirmed');
    }
    return chunk.length;
  };
  await expect(p.resume(send)).rejects.toThrow('unconfirmed');
  expect(p.confirmed).toBe(2);
  expect(await p.resume(send)).toEqual([2, 2, 1]);
  expect(calls).toEqual([
    [[1, 2], 'a', 0],
    [[3, 4], 'a', 2],
    [[3, 4], 'a', 2],
    [[5], 'a', 4],
  ]);
});
it('refuses overlapping submissions and resets for a different review', async () => {
  const p = importProgress([1], 'a', 2);
  const first = p.resume(async () => 1);
  await expect(p.resume(async () => 1)).rejects.toThrow('in progress');
  await first;
  expect(importProgress([1], 'b', 2).confirmed).toBe(0);
});
