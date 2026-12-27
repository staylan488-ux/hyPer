// The app and connected assistants use the same owner-scoped transaction.
// A reply can be lost after it commits. The replacement id also identifies a
// retry, so only the caller who actually saved it creates an Undo action.
interface Version {
  id: string;
  user_id: string | null;
  source: string | null;
  external_source?: string | null;
  external_id?: string | null;
}

export class FoodVersionChanged extends Error {
  constructor() {
    super('This meal changed. Reopen the latest saved meal before editing it.');
  }
}

export function foodBarcode(row: Version) {
  return row.external_id && (row.external_source === 'barcode' || row.external_source === 'open_food_facts')
    ? { external_source: row.external_source, external_id: row.external_id } : null;
}

interface FoodClient {
  rpc(name: 'replace_saved_food', args: {
    p_previous: Version; p_replacement: Version; p_restore: boolean;
  }): PromiseLike<{ data: unknown; error: unknown }>;
}

export async function saveFoodVersions<Row extends Version>(
  client: FoodClient, previous: Version, next: Row, restore = false,
): Promise<{ food: Row; replay: boolean }> {
  if (!previous.user_id || previous.user_id !== next.user_id || previous.id === next.id) {
    throw new FoodVersionChanged();
  }
  const { data, error } = await client.rpc('replace_saved_food', {
    p_previous: previous, p_replacement: next, p_restore: restore,
  });
  if (error) throw error;
  const result = data as { status?: string; food?: Row } | null;
  if (!result || (result.status !== 'saved' && result.status !== 'replayed')
      || result.food?.id !== next.id || result.food?.user_id !== previous.user_id || result.food?.source !== next.source) {
    throw new FoodVersionChanged();
  }
  return { food: result.food, replay: result.status === 'replayed' };
}
