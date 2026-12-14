import { useCallback } from 'react';
import { spelledName } from '../../shared/domain-spelling';
import { useAppStore } from '../store/app';

/**
 * How to show a name: your capitalization (DomBot.ai), or its plain Unicode
 * form. For text only; a name sent anywhere stays as it is.
 */
export function useSpelled(): (name: string) => string {
  const spellings = useAppStore((s) => s.domainSpellings);
  return useCallback(
    (name: string) => spelledName(name, spellings),
    [spellings],
  );
}

/** The same, outside a component (a toast). */
export function spelled(name: string): string {
  return spelledName(name, useAppStore.getState().domainSpellings);
}
