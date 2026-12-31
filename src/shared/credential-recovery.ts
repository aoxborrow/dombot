// Stored in the account's existing inventory document. Never store the
// credential, a fingerprint of it, or the provider's response in this state.
export type CredentialRecovery =
  { state: 'retry'; retryAt: number } | { state: 'paused'; incident?: string };

export const credentialDelay = 24 * 60 * 60 * 1000;

export function credentialRecovery(
  entry?: {
    authentication?: CredentialRecovery;
    lastError?: string | null;
  } | null,
): CredentialRecovery | undefined {
  if (!entry?.lastError) return;
  return entry.authentication;
}

export function authenticationFailed(error: unknown) {
  if (!(error instanceof Error)) return false;
  // Some registrars return a business error with HTTP 200. Accept only
  // unambiguous rejections, never a permission, IP or proxy diagnosis.
  const status = 'status' in error ? error.status : undefined;
  if (status === 401) return true;
  if (status != null && status !== -1 && status !== 200) return false;
  return /^(?:invalid (?:api[ _-]?)?(?:key|token|credentials)|(?:api[ _-]?)?(?:key|token) (?:is )?(?:invalid|expired|revoked)|authentication failed)[.!]?$/i.test(
    error.message.trim(),
  );
}

export function afterInventoryFailure(
  previous: CredentialRecovery | undefined,
  rejected: boolean,
  now: number,
): CredentialRecovery | undefined {
  // A failed manual probe cannot restart the background loop.
  if (previous?.state === 'paused') return previous;
  if (!rejected) return;
  return previous
    ? { state: 'paused', incident: crypto.randomUUID() }
    : { state: 'retry', retryAt: now + credentialDelay };
}

export function automaticSyncHeld(
  recovery: CredentialRecovery | undefined,
  now: number,
) {
  return (
    recovery?.state === 'paused' ||
    (recovery?.state === 'retry' && now < recovery.retryAt)
  );
}
