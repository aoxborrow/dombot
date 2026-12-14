import {
  unconfirmedFields,
  type PortfolioDetailState,
} from './portfolio-optimism';
import { domainKey } from '../../shared/account-key';
import type {
  BulkJob,
  Domain,
  DomainOpResult,
  DomainTarget,
} from '../../shared/ipc';

interface BulkState extends PortfolioDetailState {
  bulk: BulkJob | null;
  singleMutations: Record<string, number>;
}

/** Fall back to targets already known for this job when an older host omits them. */
export function withKnownBulkTargets(
  job: BulkJob,
  fallback?: readonly DomainTarget[],
  recorded = 0,
): BulkJob {
  if (job.status !== 'running' || job.outstandingTargets || !fallback)
    return job;
  const settled = new Map<string, number>();
  for (const { target } of job.results.slice(recorded)) {
    const key = domainKey(target);
    settled.set(key, (settled.get(key) ?? 0) + 1);
  }
  const outstandingTargets = fallback.filter((target) => {
    const key = domainKey(target);
    const count = settled.get(key) ?? 0;
    if (count === 0) return true;
    settled.set(key, count - 1);
    return false;
  });
  return { ...job, outstandingTargets };
}

function projectMutating(
  singleMutations: Record<string, number>,
  bulk: BulkJob | null,
) {
  const mutating: Record<string, boolean> = {};
  for (const key of Object.keys(singleMutations)) mutating[key] = true;
  if (bulk?.status === 'running') {
    for (const target of bulk.outstandingTargets ?? [])
      mutating[domainKey(target)] = true;
  }
  return mutating;
}

export function countSingleMutation(
  state: BulkState,
  key: string,
  delta: 1 | -1,
) {
  const singleMutations = { ...state.singleMutations };
  const count = (singleMutations[key] ?? 0) + delta;
  if (count > 0) singleMutations[key] = count;
  else delete singleMutations[key];
  return {
    singleMutations,
    mutating: projectMutating(singleMutations, state.bulk),
  };
}

/** A slow read cannot replace a newer job or rewind results or completion. */
export function acceptsBulkSnapshot(
  observed: BulkJob | null,
  current: BulkJob | null,
  incoming: BulkJob | null,
): boolean {
  if (!incoming || !current) return current === observed;
  if (current.id !== incoming.id) {
    return incoming.startedAt === current.startedAt
      ? current === observed
      : incoming.startedAt > current.startedAt;
  }
  return (
    incoming.results.length >= current.results.length &&
    (current.status === 'running' || incoming.status === current.status)
  );
}

/**
 * Keep a result this window already holds, but take the auth code from a
 * later copy of the same result when this one arrived without it (a host
 * strips it from the stored job, so which copy lands first is a race).
 */
export function mergeResult(
  held: DomainOpResult,
  incoming: DomainOpResult | undefined,
): DomainOpResult {
  if (
    !incoming ||
    held.data?.authCode ||
    !incoming.data?.authCode ||
    domainKey(held.target) !== domainKey(incoming.target)
  )
    return held;
  return { ...held, data: { ...held.data, ...incoming.data } };
}

/**
 * `live`: the snapshot answers an event for a job running in this session
 * (a progress or completion event), so the results it holds that this
 * window hasn't seen are fresh enough to overlay on the rows. A job first
 * seen at launch is not overlaid: its results may be older than the cache.
 */
export function applyBulkSnapshot(
  state: BulkState,
  incoming: BulkJob | null,
  live = false,
) {
  const current = incoming?.id === state.bulk?.id ? state.bulk : null;
  const recorded = current?.results.length ?? 0;
  let bulk =
    incoming &&
    withKnownBulkTargets(incoming, current?.outstandingTargets, recorded);
  let { enriched, optimisticDetail } = state;
  if (bulk) {
    const nextResults = bulk.results.slice(recorded);
    if (current) {
      // A host may strip sensitive result data between steps. Keep the prefix
      // already received by this window for the same job, filling in any
      // auth code it lacked from the incoming copy.
      const incomingResults = bulk.results;
      bulk = {
        ...bulk,
        results: [
          ...current.results.map((r, i) => mergeResult(r, incomingResults[i])),
          ...nextResults,
        ],
      };
    }
    // Overlay results while the job runs, and the ones recovered when this
    // window first sees a live job (progress that beat startBulk's answer).
    if (current ? current.status === 'running' : live) {
      let summaries: Map<string, Domain> | undefined;
      for (const { target, status, patch } of nextResults) {
        if (status !== 'ok' || !patch) continue;
        const key = domainKey(target);
        let row: Domain | undefined = enriched[key];
        if (!row && nextResults.length === 1) {
          row = state.portfolio.find((entry) => domainKey(entry) === key);
        } else if (!row) {
          if (!summaries) {
            summaries = new Map();
            for (const entry of state.portfolio) {
              const id = domainKey(entry);
              if (!summaries.has(id)) summaries.set(id, entry);
            }
          }
          row = summaries.get(key);
        }
        if (!row) continue;
        if (enriched === state.enriched) enriched = { ...enriched };
        enriched[key] = { ...row, ...patch };
        const pending = optimisticDetail[key];
        if (pending?.length) {
          if (optimisticDetail === state.optimisticDetail)
            optimisticDetail = { ...optimisticDetail };
          const remaining = unconfirmedFields(pending, patch);
          if (remaining.length) optimisticDetail[key] = remaining;
          else delete optimisticDetail[key];
        }
      }
    }
  }
  return {
    bulk,
    enriched,
    optimisticDetail,
    mutating: projectMutating(state.singleMutations, bulk),
  };
}
