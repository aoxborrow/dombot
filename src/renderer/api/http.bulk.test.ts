import { afterEach, expect, it, vi } from 'vitest';
import type { BulkJob, DomainTarget } from '../../shared/ipc';
import { useAppStore } from '../store/app';
import { createHttpApi } from './http';

afterEach(() => vi.unstubAllGlobals());

it('reattaches and steps a web job without replaying results after a stale slice', async () => {
  const targets: DomainTarget[] = ['a.com', 'b.com', 'c.com'].map(
    (domainName) => ({
      registrar: 'dynadot',
      accountId: 'example-account',
      domainName,
    }),
  );
  const results = targets.map((target) => ({
    target,
    status: 'ok' as const,
    message: '',
  }));
  const authData = { authCode: 'example-code' };
  const running: BulkJob = {
    id: 'running',
    status: 'running',
    op: { kind: 'authCode' },
    total: 3,
    results: results.slice(0, 1),
    counts: {
      ok: 1,
      failed: 0,
      skipped: 0,
      unsupported: 0,
      'rate-limited': 0,
      cancelled: 0,
      unknown: 0,
    },
    outstandingTargets: targets.slice(1),
    startedAt: 1,
    finishedAt: null,
  };
  const slices: BulkJob[] = [
    {
      ...running,
      results: [results[0], { ...results[1], data: authData }],
      counts: { ...running.counts, ok: 2 },
      outstandingTargets: targets.slice(2),
    },
    running,
    {
      ...running,
      status: 'done',
      results,
      counts: { ...running.counts, ok: 3 },
      outstandingTargets: [],
      finishedAt: 2,
    },
  ];
  const fetch = vi.fn(async (url: string) => {
    if (url === '/api/getBulkJob') return Response.json({ result: running });
    if (url === '/api/stepBulk' && slices.length)
      return Response.json({ result: { job: slices.shift(), nextAt: null } });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('document', { addEventListener: vi.fn() });
  vi.stubGlobal('fetch', fetch);
  const api = createHttpApi();
  vi.stubGlobal('window', { api });
  const store = useAppStore.getState();
  const seen: number[] = [];
  const completed = Promise.withResolvers<void>();
  const offProgress = api.onBulkProgress((event) => {
    seen.push(event.done);
    store.applyBulkProgress(event);
  });
  const offFinished = api.onBulkFinished((job) => {
    store.applyBulkFinished(job);
    completed.resolve();
  });

  try {
    await store.attachBulk();
    expect(useAppStore.getState().mutating).toEqual({
      'example-account:b.com': true,
      'example-account:c.com': true,
    });
    await completed.promise;
    expect(seen).toEqual([2, 3]);
    const state = useAppStore.getState();
    expect(state.bulk?.status).toBe('done');
    expect(state.bulk?.results).toEqual([
      results[0],
      { ...results[1], data: authData },
      results[2],
    ]);
    expect(state.mutating).toEqual({});
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/getBulkJob',
      '/api/stepBulk',
      '/api/stepBulk',
      '/api/stepBulk',
    ]);
  } finally {
    offProgress();
    offFinished();
  }
});
