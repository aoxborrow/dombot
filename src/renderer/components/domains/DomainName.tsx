import { useSpelled } from '../../lib/spelling';

/** A name as you capitalized it (lib/spelling.ts). */
export function DomainName({ name }: { name: string }) {
  return <>{useSpelled()(name)}</>;
}
