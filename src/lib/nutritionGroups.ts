import type { NutritionGroup } from '@/types';

export const DEFAULT_NAMED_MEALS = ['breakfast', 'lunch', 'dinner'] as const;

const NAMED_MEAL_TIME_MINUTES: Record<(typeof DEFAULT_NAMED_MEALS)[number], number> = {
  breakfast: 8 * 60,
  lunch: 12 * 60,
  dinner: 18 * 60,
};

export function sortNutritionGroups(groups: NutritionGroup[]): NutritionGroup[] {
  return [...groups].sort((a, b) => a.sort_order - b.sort_order || a.created_at?.localeCompare(b.created_at || '') || 0);
}

const NAMED_MEAL_ORDER: Record<NonNullable<NutritionGroup['label']>, number> = {
  breakfast: 0,
  lunch: 1,
  dinner: 2,
};

export function missingDefaultNamedMeals(groups: NutritionGroup[]): Array<(typeof DEFAULT_NAMED_MEALS)[number]> {
  const existing = new Set(groups.map((group) => group.label).filter(Boolean));
  return DEFAULT_NAMED_MEALS.filter((label) => !existing.has(label));
}

/** Insert a new free-form meal or snack beside the next named meal anchor. */
export function insertNutritionGroupByTime(
  groups: NutritionGroup[],
  newGroup: NutritionGroup,
  at: Date = new Date(),
): NutritionGroup[] {
  const ordered = sortNutritionGroups(groups).filter((group) => group.id !== newGroup.id);
  const minutes = at.getHours() * 60 + at.getMinutes();
  const insertionIndex = ordered.findIndex((group) => (
    group.label !== null && NAMED_MEAL_TIME_MINUTES[group.label] > minutes
  ));
  const target = insertionIndex < 0 ? ordered.length : insertionIndex;

  return [
    ...ordered.slice(0, target),
    newGroup,
    ...ordered.slice(target),
  ].map((group, sortOrder) => ({ ...group, sort_order: sortOrder }));
}

export function hasValidNamedMealOrder(groups: NutritionGroup[]): boolean {
  let lastNamedMealOrder = -1;

  for (const group of sortNutritionGroups(groups)) {
    if (!group.label) continue;
    const nextNamedMealOrder = NAMED_MEAL_ORDER[group.label];
    if (nextNamedMealOrder < lastNamedMealOrder) return false;
    lastNamedMealOrder = nextNamedMealOrder;
  }

  return true;
}

export function normalizeNutritionGroupOrder(groups: NutritionGroup[]): NutritionGroup[] {
  const ordered = sortNutritionGroups(groups);
  const namedMeals = ordered
    .filter((group) => group.label)
    .sort((a, b) => NAMED_MEAL_ORDER[a.label!] - NAMED_MEAL_ORDER[b.label!]);
  let namedIndex = 0;

  return ordered.map((group, sortOrder) => ({
    ...(group.label ? namedMeals[namedIndex++] : group),
    sort_order: sortOrder,
  }));
}

/**
 * The groups whose sort_order has to be written: every row in `next` that is
 * missing from `previous` or sits at a different position there. `previous`
 * includes freshly inserted rows as the database returned them, so a row that
 * already landed in place is not rewritten.
 */
export function changedGroupOrders(previous: NutritionGroup[], next: NutritionGroup[]): NutritionGroup[] {
  const previousOrder = new Map(previous.map((group) => [group.id, group.sort_order]));
  return next.filter((group) => previousOrder.get(group.id) !== group.sort_order);
}

export function moveNutritionGroup(
  groups: NutritionGroup[],
  groupId: string,
  direction: -1 | 1,
  visible?: ReadonlySet<string>,
): NutritionGroup[] | null {
  const ordered = sortNutritionGroups(groups);
  const currentIndex = ordered.findIndex((group) => group.id === groupId);
  if (currentIndex < 0 || (visible && !visible.has(groupId))) return null;
  let destinationIndex = currentIndex + direction;
  // Empty named meals are hidden in the diary. A tap crosses the next
  // visible meal, keeping Breakfast, Lunch and Dinner in order for later.
  while (ordered[destinationIndex] && visible && !visible.has(ordered[destinationIndex].id)) {
    destinationIndex += direction;
  }
  if (!ordered[destinationIndex]) return null;
  const named = Boolean(ordered[currentIndex].label);
  if (named && ordered[destinationIndex].label) return null;
  // Always move the custom group around the named meals. Moving Dinner
  // itself over a snack and an empty Lunch would put it before Lunch.
  const from = named ? destinationIndex : currentIndex;
  const to = named ? currentIndex : destinationIndex;
  const [moved] = ordered.splice(from, 1);
  ordered.splice(to, 0, moved);
  const normalized = ordered.map((group, sortOrder) => ({ ...group, sort_order: sortOrder }));

  return hasValidNamedMealOrder(normalized) ? normalized : null;
}

export function nutritionGroupLabel(group: NutritionGroup, groups: NutritionGroup[]): string {
  if (group.label) return group.label.charAt(0).toUpperCase() + group.label.slice(1);

  const orderedSameKind = sortNutritionGroups(groups).filter((candidate) => candidate.kind === group.kind);
  const ordinal = Math.max(1, orderedSameKind.findIndex((candidate) => candidate.id === group.id) + 1);
  return `${group.kind === 'snack' ? 'Snack' : 'Meal'} ${ordinal}`;
}

/**
 * A group's name as screens show it: a lone unnamed meal or snack is just
 * "Meal" or "Snack"; with more than one they are numbered.
 */
export function nutritionGroupTitle(group: NutritionGroup, groups: NutritionGroup[]): string {
  const label = nutritionGroupLabel(group, groups);
  if (group.label) return label;
  const sameKind = groups.filter((candidate) => !candidate.label && candidate.kind === group.kind).length;
  return sameKind === 1 ? label.replace(/ 1$/, '') : label;
}

/** What a food with no meal is filed under, in menus, rows and Fuel's list. */
export const NO_MEAL = 'No meal';

export function legacyMealTypeForGroup(group: NutritionGroup | null): 'breakfast' | 'lunch' | 'dinner' | 'snack' | null {
  if (!group) return null;
  if (group.label) return group.label;
  return group.kind === 'snack' ? 'snack' : null;
}
