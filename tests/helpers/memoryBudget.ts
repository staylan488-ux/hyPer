import type { SpendBudget, TrialLedger } from '../../supabase/functions/analyze-food-trial/gateway';

/**
 * In-memory stand-in for the daily AI budget (public.claim_ai_spend and
 * settle_ai_spend), in millionths of a dollar like the database: a claim
 * reserves its amount only while the day's committed total stays within the
 * budget, the account's own share and, for a new account, the share all new
 * accounts have together, and settling replaces a reservation with the real
 * cost, once. Without shares only the budget counts.
 */
export function memoryBudget(ledger: TrialLedger, budgetUsd = 5, shares: { accountUsd?: number; newAccountsUsd?: number; newAccounts?: string[] } = {}, objects?: Map<string, unknown>) {
  const micros = (usd: number) => Math.ceil(usd * 1_000_000);
  let budget = micros(Math.min(5, budgetUsd));
  let previous = Promise.resolve();
  let enabled = true;
  const days = new Map<string, number>();
  const claims = new Map<string, { date: string; userId: string; reserved: number; cost: number | null; ticket: string; paths: string[] }>();
  const committedUsd = (date: string) => (days.get(date) ?? 0) / 1_000_000;
  const isNew = (userId: string) => shares.newAccounts?.includes(userId) ?? false;
  const held = (date: string, whose: (userId: string) => boolean) => [...claims.values()]
    .filter(claim => claim.date === date && whose(claim.userId)).reduce((sum, claim) => sum + (claim.cost ?? claim.reserved), 0);
  const accountLeft = (date: string, userId: string) => micros(shares.accountUsd ?? 1_000_000) - held(date, id => id === userId);
  const newAccountsLeft = (date: string, userId: string) => isNew(userId) ? micros(shares.newAccountsUsd ?? 1_000_000) - held(date, isNew) : null;
  const store: SpendBudget & {
    claims: typeof claims;
    committedUsd: typeof committedUsd;
    setEnabled(value: boolean): void;
    setBudget(usd: number): void;
  } = {
    claims,
    committedUsd,
    setEnabled(value) { enabled = value; },
    setBudget(usd) { budget = micros(Math.min(5, usd)); },
    async status(date, userId) {
      const newLeft = newAccountsLeft(date, userId);
      return {
        enabled, budgetUsd: budget / 1_000_000, committedUsd: committedUsd(date),
        accountLeftUsd: accountLeft(date, userId) / 1_000_000, newAccountsLeftUsd: newLeft === null ? null : newLeft / 1_000_000,
      };
    },
    async claim({ key, userId, date, reserveUsd, ticket, slot, requestId, analysisVersion }) {
      const wait = previous;
      let done!: () => void;
      previous = new Promise(resolve => { done = resolve; });
      await wait;
      try {
        if (!enabled) return 'disabled';
        if (claims.has(key)) return 'duplicate';
        const reserved = micros(reserveUsd);
        const committed = days.get(date) ?? 0;
        if (committed + reserved > budget) return 'exhausted';
        if (reserved > accountLeft(date, userId)) return 'account_exhausted';
        if (reserved > (newAccountsLeft(date, userId) ?? Infinity)) return 'new_accounts_exhausted';
        const base = `food-v1/${userId.toLowerCase()}/${date}`;
        const claimPath = `${base}/claims/${requestId}.json`;
        const slotPath = `${base}/slots/${slot}.json`;
        const claim = { requestId, analysisVersion, createdAt: new Date().toISOString() };
        if (await ledger.read(claimPath)) return 'duplicate';
        if (!await ledger.insert(slotPath, claim)) return 'slot_taken';
        if (!await ledger.insert(claimPath, claim)) throw new Error('Claim conflict');
        claims.set(key, { date, userId, reserved, cost: null, ticket, paths: [slotPath, claimPath] });
        days.set(date, committed + reserved);
        return 'claimed';
      } finally { done(); }
    },
    async cancel(key, ticket) {
      const claim = claims.get(key);
      if (!claim || claim.ticket !== ticket || claim.cost !== null) return;
      claims.delete(key);
      for (const path of claim.paths) objects?.delete(path);
      days.set(claim.date, (days.get(claim.date) ?? 0) - claim.reserved);
    },
    async settle(key, costUsd) {
      const claim = claims.get(key);
      if (!claim || claim.cost !== null) return;
      claim.cost = micros(costUsd);
      days.set(claim.date, Math.max(0, (days.get(claim.date) ?? 0) - claim.reserved + claim.cost));
    },
  };
  return store;
}
