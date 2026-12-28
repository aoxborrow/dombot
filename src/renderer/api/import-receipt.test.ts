import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHttpApi } from './http';
beforeEach(() => {
  vi.stubGlobal('document', { addEventListener: vi.fn() });
  vi.stubGlobal('window', { addEventListener: vi.fn() });
});
afterEach(() => vi.unstubAllGlobals());
const rows = [{ line: 1, domain: 'example.net' }],
  options = { importId: 'batch-1' };
const receipt = {
  ...options,
  counts: { new: 1, update: 0, unchanged: 0, history: 0 },
  newFolders: [],
  outcomes: [
    {
      line: 1,
      domain: 'example.net',
      result: 'new',
      warnings: [],
      changes: [],
    },
  ],
};
it.each([
  null,
  {},
  { ...receipt, importId: 'other' },
  { ...receipt, outcomes: [] },
  { ...receipt, counts: { ...receipt.counts, new: 0 } },
  { ...receipt, outcomes: [{ ...receipt.outcomes[0], domain: 'other.net' }] },
])('never accepts an unconfirmed batch %#', async (result) => {
  const send = vi.fn(async () => Response.json({ result }));
  vi.stubGlobal('fetch', send);
  await expect(createHttpApi().importDomains(rows, options)).rejects.toThrow(
    'unconfirmed',
  );
  expect(send).toHaveBeenCalledTimes(1);
});
it('accepts a matching receipt', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ result: receipt }));
  await expect(createHttpApi().importDomains(rows, options)).resolves.toEqual(
    receipt,
  );
});
