/** Applies the offline address ranges of ADR 0067 to an already parsed,
 * canonical IP literal. Both the OPEN parser and persisted proof use this rule. */
export function campaignLanRange(host: string): boolean {
  if (host.includes(':')) {
    return host === '::1' || /^f[cd][0-9a-f]{2}:/u.test(host) || /^fe[89ab][0-9a-f]:/u.test(host);
  }
  const [first, second] = host.split('.').map(Number);
  // Technical offline-network policy; these ranges confer no campaign authority.
  return (
    first === 127 ||
    first === 10 ||
    (first === 172 && second !== undefined && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  );
}
