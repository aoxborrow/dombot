import { it, expect } from 'vitest';
import {
  afterInventoryFailure,
  authenticationFailed,
  automaticSyncHeld,
} from './credential-recovery';

it('separates credential rejection from transport, permission, rate limit and proxy errors', () => {
  for (const status of [403, 407, 429, 500, 503])
    expect(
      authenticationFailed(Object.assign(new Error('invalid key'), { status })),
    ).toBe(false);
  expect(authenticationFailed(new Error('Proxy authentication failed'))).toBe(
    false,
  );
  expect(authenticationFailed(new Error('Invalid API key'))).toBe(true);
  expect(
    authenticationFailed(new Error('invalid token for domain 401.example')),
  ).toBe(false);
  const first = afterInventoryFailure(undefined, true, 100)!;
  expect(automaticSyncHeld(first, 86400099)).toBe(true);
  expect(automaticSyncHeld(first, 86400100)).toBe(false);
  expect(afterInventoryFailure(first, false, 86400100)).toBeUndefined();
  const paused = afterInventoryFailure(first, true, 86400100)!;
  expect(automaticSyncHeld(paused, Number.MAX_SAFE_INTEGER)).toBe(true);
  expect(afterInventoryFailure(paused, false, 99999999)).toEqual(paused);
  expect(afterInventoryFailure(paused, true, 99999999)).toEqual(paused);
});
