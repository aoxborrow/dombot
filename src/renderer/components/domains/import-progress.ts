// One checkpoint belongs to one immutable review. Only confirmed chunks advance it.
export function importProgress<T, R>(
  rows: readonly T[],
  id: string,
  size: number,
) {
  let next = 0,
    running = false;
  const receipts: R[] = [];
  return {
    id,
    get confirmed() {
      return next;
    },
    async resume(send: (chunk: T[], id: string, offset: number) => Promise<R>) {
      if (running) throw Error('Import already in progress.');
      running = true;
      try {
        while (next < rows.length) {
          const chunk = rows.slice(next, next + size);
          const receipt = await send(chunk, id, next);
          receipts.push(receipt);
          next += chunk.length;
        }
        return receipts;
      } finally {
        running = false;
      }
    },
  };
}
