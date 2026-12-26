import { vi } from 'vitest';

const steps = [
  'select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq', 'in',
  'gte', 'lte', 'order', 'limit', 'abortSignal',
] as const;

export type Chain = Record<typeof steps[number] | 'single' | 'maybeSingle', ReturnType<typeof vi.fn>> & {
  error: unknown;
};

/** Record the query steps. A test can replace any step with its own reply. */
export function createChain(overrides: Partial<Chain> = {}): Chain {
  const chain = { error: null } as Chain;
  for (const step of steps) chain[step] = vi.fn().mockReturnValue(chain);
  chain.single = vi.fn().mockResolvedValue({ data: null, error: null });
  chain.maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
  return Object.assign(chain, overrides);
}

export function fromTables(tables: Record<string, Chain>) {
  return (table: string) => {
    if (!Object.hasOwn(tables, table)) throw new Error(`Unexpected table: ${table}`);
    return tables[table];
  };
}
