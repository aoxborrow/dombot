import type { Domain, DomainOpResult } from '../../shared/ipc';
import { domainKey } from '../../shared/account-key';

interface PendingPatch {
  order: number;
  fields: Partial<Domain>;
}

export interface PortfolioDetailState {
  portfolio: readonly Domain[];
  enriched: Record<string, Domain>;
  optimisticDetail: Record<string, readonly PendingPatch[]>;
}

export function findPortfolioRow(state: PortfolioDetailState, key: string) {
  return (
    state.enriched[key] ?? state.portfolio.find((row) => domainKey(row) === key)
  );
}

function replacePending(
  state: PortfolioDetailState,
  key: string,
  pending: readonly PendingPatch[],
) {
  const optimisticDetail = { ...state.optimisticDetail };
  if (pending.length) optimisticDetail[key] = pending;
  else delete optimisticDetail[key];
  return optimisticDetail;
}

export function stagePortfolioPatch(
  state: PortfolioDetailState,
  key: string,
  order: number,
  fields: Partial<Domain>,
) {
  return replacePending(state, key, [
    ...(state.optimisticDetail[key] ?? []),
    { order, fields },
  ]);
}

export function unconfirmedFields(
  pending: readonly PendingPatch[],
  fields: Partial<Domain>,
  throughOrder = Infinity,
): PendingPatch[] {
  const confirmedKeys = Object.keys(fields) as (keyof Domain)[];
  return pending.flatMap((layer) => {
    if (layer.order > throughOrder) return [layer];
    if (!confirmedKeys.some((field) => Object.hasOwn(layer.fields, field)))
      return [layer];
    const fields = { ...layer.fields };
    for (const field of confirmedKeys) delete fields[field];
    return Object.keys(fields).length ? [{ ...layer, fields }] : [];
  });
}

/** Confirmed fields retire earlier guesses for the same fields on this row. */
export function confirmPortfolioPatch(
  state: PortfolioDetailState,
  key: string,
  fields: Partial<Domain>,
  allowSummary = true,
  throughOrder = Infinity,
): Partial<Pick<PortfolioDetailState, 'enriched' | 'optimisticDetail'>> {
  const row = allowSummary ? findPortfolioRow(state, key) : state.enriched[key];
  if (!row) return {};
  const enriched = { ...state.enriched, [key]: { ...row, ...fields } };
  const pending = state.optimisticDetail[key];
  if (!pending?.length) return { enriched };

  const remaining = unconfirmedFields(pending, fields, throughOrder);
  return { enriched, optimisticDetail: replacePending(state, key, remaining) };
}

/** Settling a write removes only its own speculative layer. */
export function settlePortfolioPatch(
  state: PortfolioDetailState,
  key: string,
  order: number,
  startedWithRow: boolean,
  result: DomainOpResult | undefined,
) {
  const pending = state.optimisticDetail[key] ?? [];
  const own = pending.find((layer) => layer.order === order);
  const optimisticDetail = own
    ? replacePending(
        state,
        key,
        pending.filter((layer) => layer !== own),
      )
    : state.optimisticDetail;
  const confirmed =
    result?.status === 'ok' && (own || result.patch)
      ? confirmPortfolioPatch(
          { ...state, optimisticDetail },
          key,
          { ...own?.fields, ...result.patch },
          startedWithRow,
          order,
        )
      : {};
  return { optimisticDetail, ...confirmed };
}

let lastView:
  (PortfolioDetailState & { displayed: Record<string, Domain> }) | undefined;

/** Stable snapshot for consumers that display the user's pending changes. */
export function selectDisplayedDetail(
  state: PortfolioDetailState,
): Record<string, Domain> {
  if (
    lastView?.portfolio === state.portfolio &&
    lastView.enriched === state.enriched &&
    lastView.optimisticDetail === state.optimisticDetail
  )
    return lastView.displayed;

  let displayed = state.enriched;
  for (const [key, pending] of Object.entries(state.optimisticDetail)) {
    const row = findPortfolioRow(state, key);
    if (!row) continue;
    if (displayed === state.enriched) displayed = { ...displayed };
    displayed[key] = Object.assign(
      { ...row },
      ...pending.map((layer) => layer.fields),
    );
  }
  lastView = {
    portfolio: state.portfolio,
    enriched: state.enriched,
    optimisticDetail: state.optimisticDetail,
    displayed,
  };
  return displayed;
}
