// Saving a new recipe must never send a previous diary entry's nutrition back
// to the server. Only its listing and barcode can change. The temporary link
// keeps the original in Saved and lets a retry finish a barcode transfer.
interface Link {
  external_source?: string | null;
  external_id?: string | null;
}
interface Version extends Link {
  id: string;
  user_id: string | null;
  source: string | null;
}
type Listing = Pick<Version, 'source'> & Required<Link>;
const editing = 'saved_meal_edit';
const empty = { external_source: null, external_id: null };

export class FoodVersionChanged extends Error {
  constructor() {
    super('This meal changed. Reopen the latest saved meal before editing it.');
  }
}

export function foodLink(row: Version, nextId: string): Required<Link> {
  if (row.external_source !== editing) {
    return { external_source: row.external_source ?? null, external_id: row.external_id ?? null };
  }
  let fields: unknown;
  try { fields = JSON.parse(row.external_id ?? ''); } catch { throw new FoodVersionChanged(); }
  if (!Array.isArray(fields) || fields.length !== 3 || fields[0] !== nextId ||
      !fields.slice(1).every(value => value === null || typeof value === 'string')) {
    throw new FoodVersionChanged();
  }
  return { external_source: fields[1], external_id: fields[2] };
}

export function foodBarcode(link: Link) {
  return link.external_id && (link.external_source === 'barcode' || link.external_source === 'open_food_facts')
    ? { external_source: link.external_source, external_id: link.external_id } : null;
}

interface VersionStore<Row extends Version> {
  read(id: string): Promise<Row | null>;
  // Compare id, owner, source and both external keys in the write itself.
  changeListing(expected: Row, listing: Listing): Promise<boolean>;
  insert(row: Row): Promise<void>;
}

export async function saveFoodVersions<Row extends Version>(
  store: VersionStore<Row>, previous: Row, next: Row,
): Promise<{ food: Row; replay: boolean }> {
  if (!previous.user_id || previous.user_id !== next.user_id || previous.id === next.id || next.source !== 'saved_meal') {
    throw new FoodVersionChanged();
  }
  const link = foodLink(previous, next.id);
  const barcode = foodBarcode(link);
  const pending = {
    ...previous, external_source: editing, external_id: JSON.stringify([next.id, link.external_source, link.external_id]),
  };
  const current = async () => {
    const row = await store.read(next.id);
    if (row && (row.user_id !== previous.user_id || row.source !== 'saved_meal')) throw new FoodVersionChanged();
    return row;
  };
  let food = await current();
  if (previous.external_source !== editing) {
    if (food) {
      if (previous.source !== 'manual_entry') throw new FoodVersionChanged();
      return { food, replay: true };
    }
    const claimed = await store.changeListing(previous, {
      source: previous.source, external_source: editing, external_id: pending.external_id,
    });
    if (!claimed) {
      const latest = await store.read(previous.id);
      if (latest?.user_id !== previous.user_id) throw new FoodVersionChanged();
      if (latest.source === 'manual_entry' && !latest.external_source) {
        const saved = await current();
        if (saved) return { food: saved, replay: true };
      }
      if (latest.external_source !== editing || latest.external_id !== pending.external_id) throw new FoodVersionChanged();
    }
  }

  // An insert, never an upsert. Even two simultaneous retries cannot revert a
  // correction made to the replacement since its first successful save.
  if (!food) {
    const candidate = { ...next, ...(barcode ?? empty) };
    try {
      await store.insert(candidate);
      food = candidate;
    } catch (error) {
      food = await current();
      if (!food) {
        // A definite refusal leaves the original listing and barcode intact.
        // On a lost connection the link is enough to resume on the next call.
        if (error && typeof error === 'object' && 'code' in error && /^\d{5}$/.test(String(error.code))) {
          await store.changeListing(pending, { source: previous.source, ...link });
        }
        throw error;
      }
    }
  }
  const retired = await store.changeListing(pending, {
    source: 'manual_entry', ...(barcode ? empty : link),
  });
  if (!retired) {
    const latest = await store.read(previous.id);
    if (latest?.user_id !== previous.user_id || latest.source !== 'manual_entry' || latest.external_source === editing) {
      throw new FoodVersionChanged();
    }
    const saved = await current();
    if (!saved) throw new FoodVersionChanged();
    return { food: saved, replay: true };
  }
  return { food, replay: false };
}

// Keep the Deno and iPhone clients on the same conditional write without
// importing either runtime's Supabase package into the other.
interface Filter {
  eq(key: string, value: string): Filter;
  is(key: string, value: null): Filter;
  select(columns: 'id'): {
    maybeSingle(): PromiseLike<{ data: unknown; error: unknown }>;
  };
}

export async function changeFoodListing(query: Filter, expected: Version): Promise<boolean> {
  if (!expected.user_id) throw new FoodVersionChanged();
  let match = query.eq('id', expected.id).eq('user_id', expected.user_id);
  for (const key of ['source', 'external_source', 'external_id'] as const) {
    const value = expected[key];
    match = value == null ? match.is(key, null) : match.eq(key, value);
  }
  const { data, error } = await match.select('id').maybeSingle();
  if (error) throw error;
  return Boolean(data);
}
