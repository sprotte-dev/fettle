// Which types a new issue can have.
import type { CreateType, Kind } from "../backend";

/**
 * The types that fit below the parent. Without one, everything except for subtasks. Jira may not
 * tell the level of a type, and then only Jira can decide.
 */
export function fittingTypes(types: CreateType[], parent: Kind | null | undefined) {
  if (parent === undefined) return types.filter(({ isSubtask }) => !isSubtask);
  const level = types.find(({ id }) => id === parent?.id)?.level ?? null;
  return types.filter((type) => level === null || type.level === null || type.level === level - 1);
}

/** The types an issue of this type can belong to. */
export const parentTypes = (types: CreateType[], { level }: CreateType) =>
  types.filter((type) => level !== null && type.level === level + 1);

/** The type the user has chosen. If it does not fit any more, the one they most likely want. */
export function pickType(
  types: CreateType[],
  parent: Kind | null | undefined,
  chosen: Kind | null,
  lastUsed: string | undefined,
) {
  const fitting = fittingTypes(types, parent);
  const find = (isIt: (type: CreateType) => boolean) => fitting.find(isIt);
  return (
    // Another project can have the same type with another ID.
    find(({ id }) => id === chosen?.id) ??
    find(({ name }) => name === chosen?.name) ??
    (parent !== undefined ? find(({ isSubtask }) => isSubtask) : undefined) ??
    find(({ name }) => name === lastUsed) ??
    find(({ level }) => level === 0) ??
    fitting[0]
  );
}
