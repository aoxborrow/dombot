import { selectDisplayedDetail } from './portfolio-optimism';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { domainKey } from '../../shared/account-key';
import type {
  BulkJob,
  Domain,
  DomainOp,
  DomainOpResult,
  DomainTarget,
  DombotApi,
} from '../../shared/ipc';
import { useAppStore } from './app';

const first: DomainTarget = {
  registrar: 'dynadot',
  accountId: 'account-a',
  domainName: 'example.com',
};
const second: DomainTarget = { ...first, domainName: 'example.net' };
const sameName: DomainTarget = { ...first, accountId: 'account-b' };
const lock: DomainOp = { kind: 'lock', locked: true };
const counts: BulkJob['counts'] = {
  ok: 0,
  failed: 0,
  unsupported: 0,
  skipped: 0,
  'rate-limited': 0,
  cancelled: 0,
  unknown: 0,
};
const running: BulkJob = {
  id: 'job',
  status: 'running',
  startedAt: 1,
  finishedAt: null,
  op: lock,
  total: 2,
  results: [],
  counts,
  outstandingTargets: [first, second],
};
const result: DomainOpResult = {
  target: first,
  status: 'ok',
  message: '',
  patch: { locked: true },
};
const secondResult = { ...result, target: second };
const finished: BulkJob = {
  ...running,
  status: 'done',
  finishedAt: 2,
  results: [result, secondResult],
  counts: { ...counts, ok: 2 },
  outstandingTargets: [],
};
const progress = { jobId: running.id, done: 1, total: 2, result };
const laterProgress = { ...progress, done: 2, result: secondResult };
const firstKey = domainKey(first);
const secondKey = domainKey(second);

function stubApi(api: Partial<DombotApi>) {
  vi.stubGlobal('window', { api });
}

beforeEach(() => {
  useAppStore.setState({
    portfolio: [first, second, sameName].map(
      (target) => ({ ...target, locked: false }) as Domain,
    ),
    enriched: {},
    mutating: {},
    singleMutations: {},
    optimisticDetail: {},
    bulk: null,
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('bulk row ownership', () => {
  it('reattaches only outstanding rows and identifies them by account and name', async () => {
    const snapshot = {
      ...running,
      results: [secondResult],
      counts: { ...counts, ok: 1 },
      outstandingTargets: [first],
    };
    stubApi({ getBulkJob: async () => snapshot });
    await useAppStore.getState().attachBulk();
    expect(useAppStore.getState().mutating).toEqual({ [firstKey]: true });
  });

  it('shows an older host job without guessing which rows are outstanding', async () => {
    const legacy = { ...running, outstandingTargets: undefined };
    stubApi({ getBulkJob: async () => legacy });
    await useAppStore.getState().attachBulk();
    expect(useAppStore.getState().bulk).toEqual(legacy);
    expect(useAppStore.getState().mutating).toEqual({});
  });

  it('uses the known selection and remaining results with an older host', async () => {
    const legacy = { ...running, outstandingTargets: undefined };
    stubApi({
      startBulk: async () => legacy,
      getBulkJob: async () => ({
        ...legacy,
        results: [result],
        counts: { ...counts, ok: 1 },
      }),
    });
    const store = useAppStore.getState();
    await store.startBulk([first, second], lock);
    expect(useAppStore.getState().mutating).toEqual({
      [firstKey]: true,
      [secondKey]: true,
    });
    await store.attachBulk();
    expect(useAppStore.getState().mutating).toEqual({ [secondKey]: true });
  });

  it('keeps an overlapping single or bulk action busy until its own result', async () => {
    const firstWrite = Promise.withResolvers<DomainOpResult>();
    const secondWrite = Promise.withResolvers<DomainOpResult>();
    stubApi({
      startBulk: async () => running,
      applyDomainOp: (target) =>
        target === first ? firstWrite.promise : secondWrite.promise,
    });
    const store = useAppStore.getState();
    await store.startBulk([first, second], lock);
    const firstAction = store.applyDomainOp(first, lock);
    const secondAction = store.applyDomainOp(second, lock);
    firstWrite.resolve(result);
    await firstAction;
    expect(useAppStore.getState().mutating).toEqual({
      [firstKey]: true,
      [secondKey]: true,
    });

    store.applyBulkProgress(progress);
    store.applyBulkFinished(finished);
    expect(useAppStore.getState().mutating).toEqual({ [secondKey]: true });
    secondWrite.resolve(secondResult);
    await secondAction;
    expect(useAppStore.getState().mutating).toEqual({});
  });
});

describe('bulk progress ordering', () => {
  it.each(['attach', 'start'] as const)(
    'keeps a completion received before %s returns',
    async (action) => {
      const read = Promise.withResolvers<BulkJob>();
      stubApi({
        startBulk: () => read.promise,
        getBulkJob: () => read.promise,
      });
      const store = useAppStore.getState();
      const request =
        action === 'attach'
          ? store.attachBulk()
          : store.startBulk([first, second], lock);
      store.applyBulkFinished(finished);
      read.resolve(running);
      await request;
      expect(useAppStore.getState().bulk).toEqual(finished);
      expect(useAppStore.getState().mutating).toEqual({});
    },
  );

  it('reconciles progress that arrives before the starting snapshot', async () => {
    const start = Promise.withResolvers<BulkJob>();
    const getBulkJob = vi.fn<DombotApi['getBulkJob']>().mockResolvedValue({
      ...running,
      results: [result],
      counts: { ...counts, ok: 1 },
      outstandingTargets: [second],
    });
    stubApi({ startBulk: () => start.promise, getBulkJob });
    const store = useAppStore.getState();
    const starting = store.startBulk([first, second], lock);
    store.applyBulkProgress(progress);
    await vi.waitFor(() =>
      expect(useAppStore.getState().bulk?.results).toEqual([result]),
    );
    start.resolve(running);
    await starting;

    expect(getBulkJob).toHaveBeenCalledOnce();
    expect(useAppStore.getState().bulk?.counts.ok).toBe(1);
    expect(useAppStore.getState().mutating).toEqual({ [secondKey]: true });
  });

  it('ignores a prior job snapshot and completion after a newer attach', async () => {
    const read = Promise.withResolvers<BulkJob>();
    const newer = {
      ...running,
      id: 'newer',
      startedAt: 3,
      outstandingTargets: [second],
    };
    stubApi({
      getBulkJob: vi
        .fn<DombotApi['getBulkJob']>()
        .mockReturnValueOnce(read.promise)
        .mockResolvedValueOnce(newer),
    });
    const store = useAppStore.getState();
    const attaching = store.attachBulk();
    await store.attachBulk();
    store.applyBulkFinished(finished);
    read.resolve(running);
    await attaching;
    expect(useAppStore.getState().bulk).toEqual(newer);
    expect(useAppStore.getState().mutating).toEqual({ [secondKey]: true });
  });

  it('keeps progress when an older snapshot and a duplicate arrive late', async () => {
    const read = Promise.withResolvers<BulkJob>();
    stubApi({ startBulk: async () => running, getBulkJob: () => read.promise });
    const store = useAppStore.getState();
    await store.startBulk([first, second], lock);
    const attaching = store.attachBulk();
    store.applyBulkProgress(progress);
    store.applyBulkProgress({
      ...progress,
      result: { ...result, patch: { locked: false } },
    });
    read.resolve(running);
    await attaching;
    const state = useAppStore.getState();
    expect(state.bulk?.results).toEqual([result]);
    expect(state.bulk?.counts.ok).toBe(1);
    expect(state.mutating).toEqual({ [secondKey]: true });
    expect(state.enriched[firstKey].locked).toBe(true);
  });

  it('fetches an authoritative snapshot for a gap and applies its results in order', async () => {
    const read = Promise.withResolvers<BulkJob>();
    const getBulkJob = vi.fn<DombotApi['getBulkJob']>(() => read.promise);
    stubApi({ startBulk: async () => running, getBulkJob });
    const store = useAppStore.getState();
    await store.startBulk([first, second], lock);
    store.applyBulkProgress(laterProgress);
    store.applyBulkProgress(laterProgress);
    expect(getBulkJob).toHaveBeenCalledOnce();
    expect(useAppStore.getState().bulk?.results).toEqual([]);
    expect(useAppStore.getState().enriched).toEqual({});

    read.resolve({ ...finished, status: 'running', finishedAt: null });
    await vi.waitFor(() =>
      expect(useAppStore.getState().bulk?.results).toEqual([
        result,
        secondResult,
      ]),
    );
    store.applyBulkProgress(progress);
    store.applyBulkProgress(laterProgress);
    expect(useAppStore.getState().bulk?.counts.ok).toBe(2);
    expect(useAppStore.getState().mutating).toEqual({});
    expect(useAppStore.getState().enriched[firstKey].locked).toBe(true);
    expect(useAppStore.getState().enriched[secondKey].locked).toBe(true);
  });

  it('overlays results recovered when progress beats the starting snapshot', async () => {
    const start = Promise.withResolvers<BulkJob>();
    stubApi({
      startBulk: () => start.promise,
      getBulkJob: async () => ({
        ...running,
        results: [result],
        counts: { ...counts, ok: 1 },
        outstandingTargets: [second],
      }),
    });
    const store = useAppStore.getState();
    const starting = store.startBulk([first, second], lock);
    store.applyBulkProgress(progress);
    await vi.waitFor(() =>
      expect(useAppStore.getState().bulk?.results).toEqual([result]),
    );
    start.resolve(running);
    await starting;
    expect(useAppStore.getState().enriched[firstKey].locked).toBe(true);
    expect(useAppStore.getState().mutating).toEqual({ [secondKey]: true });
  });

  it('does not overlay an old job first seen at launch', async () => {
    stubApi({ getBulkJob: async () => finished });
    await useAppStore.getState().attachBulk();
    expect(useAppStore.getState().bulk?.results).toHaveLength(2);
    expect(useAppStore.getState().enriched).toEqual({});
  });
});

describe('bulk auth codes', () => {
  const codes: DomainOp = { kind: 'authCode' };
  const redacted: DomainOpResult = { target: first, status: 'ok', message: '' };
  const withCode = { ...redacted, data: { authCode: 'EPP-1' } };
  const job = (results: DomainOpResult[], status: BulkJob['status']) => ({
    ...running,
    op: codes,
    total: 1,
    status,
    finishedAt: status === 'running' ? null : 2,
    results,
    counts: { ...counts, ok: results.length },
    outstandingTargets: status === 'running' ? [first] : [],
  });

  it('fills in a code that a redacted snapshot left out', () => {
    useAppStore.setState({ bulk: job([redacted], 'done') });
    useAppStore.getState().applyBulkFinished(job([withCode], 'done'));
    expect(useAppStore.getState().bulk?.results).toEqual([withCode]);
  });

  it('keeps a code a later redacted snapshot leaves out', () => {
    useAppStore.setState({ bulk: job([withCode], 'done') });
    useAppStore.getState().applyBulkFinished(job([redacted], 'done'));
    expect(useAppStore.getState().bulk?.results).toEqual([withCode]);
  });

  it('takes a code from progress for a result a redacted snapshot recorded', () => {
    useAppStore.setState({ bulk: job([redacted], 'running') });
    useAppStore.getState().applyBulkProgress({
      jobId: running.id,
      done: 1,
      total: 1,
      result: withCode,
    });
    const bulk = useAppStore.getState().bulk;
    expect(bulk?.results).toEqual([withCode]);
    expect(bulk?.counts.ok).toBe(1);
  });
});

describe('overlapping row updates', () => {
  it.each([{ nameservers: ['ns1.example'] }, { locked: true }])(
    'keeps confirmed bulk fields %o after a single edit fails',
    async (patch) => {
      const single = Promise.withResolvers<DomainOpResult>();
      stubApi({
        applyDomainOp: () => single.promise,
        startBulk: async () => running,
      });
      const store = useAppStore.getState();
      const pending = store.applyDomainOp(first, lock, { locked: true });
      expect(
        selectDisplayedDetail(useAppStore.getState())[firstKey].locked,
      ).toBe(true);
      await store.startBulk([first, second], lock);
      store.applyBulkProgress({ ...progress, result: { ...result, patch } });
      single.resolve({ target: first, status: 'failed', message: 'declined' });
      await pending;
      expect(useAppStore.getState().enriched[firstKey]).toMatchObject({
        locked: false,
        ...patch,
      });
      expect(useAppStore.getState().optimisticDetail).toEqual({});
    },
  );
});

it('copies each row map once when recovering a batch of unseen results', () => {
  const rows = Array.from(
    { length: 100 },
    (_, i) =>
      ({
        ...first,
        domainName: 'bulk-' + i + '.example',
        locked: false,
      }) as Domain,
  );
  const details = Object.fromEntries(rows.map((row) => [domainKey(row), row]));
  const pending = Object.fromEntries(
    rows.map((row) => [
      domainKey(row),
      [{ order: 1, fields: { locked: false, privacy: true } }],
    ]),
  );
  const detailCopies = vi.fn(Reflect.ownKeys);
  const pendingCopies = vi.fn(Reflect.ownKeys);
  useAppStore.setState({
    portfolio: rows,
    enriched: new Proxy<typeof details>(details, { ownKeys: detailCopies }),
    optimisticDetail: new Proxy<typeof pending>(pending, {
      ownKeys: pendingCopies,
    }),
  });
  useAppStore.getState().applyBulkFinished({
    ...finished,
    total: rows.length,
    counts: { ...counts, ok: rows.length },
    results: rows.map((row) => ({
      ...result,
      target: { ...first, domainName: row.domainName },
    })),
  });
  const state = useAppStore.getState();
  expect(detailCopies).toHaveBeenCalledTimes(1);
  expect(pendingCopies).toHaveBeenCalledTimes(1);
  for (const row of rows) {
    expect(state.enriched[domainKey(row)].locked).toBe(true);
    expect(state.optimisticDetail[domainKey(row)][0].fields).toEqual({
      privacy: true,
    });
    expect(details[domainKey(row)].locked).toBe(false);
  }
});
