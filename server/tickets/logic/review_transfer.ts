import type { Principal } from '../../core/contracts.ts';
export function same_principal(a: Principal, b: Principal): boolean {
  return a.kind === b.kind && a.id === b.id;
}
