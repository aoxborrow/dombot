import { beforeEach, describe, expect, it, vi } from 'vitest';

const getActiveRegistrars = vi.fn<() => string[]>();
const getPortfolio = vi.fn();
const syncDueAccounts = vi.fn();
vi.mock('./registrars', () => ({
  getActiveRegistrars: () => getActiveRegistrars(),
  getPortfolio: (...a: unknown[]) => getPortfolio(...a),
  syncDueAccounts: (ms: number) => syncDueAccounts(ms),
}));
const isBulkRunning = vi.fn<() => boolean>();
vi.mock('./bulk-jobs', () => ({ isBulkRunning: () => isBulkRunning() }));
const broadcastPortfolioChanged = vi.fn();
vi.mock('../events', () => ({
  broadcastPortfolioChanged: () => broadcastPortfolioChanged(),
}));
const syncMarkets = vi.fn<(ifOlderThanMs?: number) => Promise<number>>();
vi.mock('./markets/sync', () => ({
  syncMarkets: (ms?: number) => syncMarkets(ms),
}));
vi.mock('./settings', () => ({
  getSettings: () => ({ autoSyncIntervalMinutes: 60 }),
}));

import { syncAll } from './auto-sync';

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse('2026-06-01T12:00:00Z'));
  getActiveRegistrars.mockReturnValue(['dynadot']);
  isBulkRunning.mockReturnValue(false);
  getPortfolio.mockResolvedValue({});
  syncMarkets.mockResolvedValue(0);
  syncDueAccounts.mockResolvedValue(false);
});

describe('syncAll', () => {
  it('syncs and notifies', async () => {
    expect(await syncAll()).toBe(true);
    expect(getPortfolio).toHaveBeenCalledWith(true, true);
    expect(broadcastPortfolioChanged).toHaveBeenCalledTimes(1);
  });

  it('skips with nothing configured or a bulk job running', async () => {
    getActiveRegistrars.mockReturnValue([]);
    expect(await syncAll()).toBe(false);
    getActiveRegistrars.mockReturnValue(['dynadot']);
    isBulkRunning.mockReturnValue(true);
    expect(await syncAll()).toBe(false);
    expect(getPortfolio).not.toHaveBeenCalled();
  });

  it('syncs market accounts too, with or without registrars', async () => {
    getActiveRegistrars.mockReturnValue([]);
    syncMarkets.mockResolvedValue(1);
    expect(await syncAll(60_000)).toBe(true);
    expect(syncMarkets).toHaveBeenCalledWith(60_000);
    expect(getPortfolio).not.toHaveBeenCalled();
  });

  it('delegates interval selection and broadcasts only actual work', async () => {
    expect(await syncAll(86400000)).toBe(false);
    expect(syncDueAccounts).toHaveBeenCalledWith(86400000);
    expect(broadcastPortfolioChanged).not.toHaveBeenCalled();
    syncDueAccounts.mockResolvedValueOnce(true);
    expect(await syncAll(86400000)).toBe(true);
    expect(getPortfolio).not.toHaveBeenCalled();
    expect(broadcastPortfolioChanged).toHaveBeenCalledTimes(1);
  });

  it('reports false and does not notify when the sync throws', async () => {
    getPortfolio.mockRejectedValue(new Error('boom'));
    expect(await syncAll()).toBe(false);
    expect(broadcastPortfolioChanged).not.toHaveBeenCalled();
  });
});
