import { useState } from "react";
import type { Issue } from "../backend";
import { useRemembered } from "../shared/saved";

export interface SelectableTile {
  key: string;
  /** Those on the screen. */
  issues: Issue[];
}

/**
 * The current list of a dashboard and its selected issue, which stays when others appear above it.
 * When it disappears, the one that takes its place is next. A list without issues can be the current
 * one as well, so that the keyboard reaches it. An issue that the user opens is selected.
 */
export function useTileSelection<T extends SelectableTile>(
  id: string,
  tiles: T[],
  isLoaded: boolean,
  openId: string | undefined,
) {
  const [selection, setSelection] = useRemembered<{ key?: string; id?: string; index: number }>(
    `selection:${id}`,
    { index: 0 },
  );
  const [followedId, setFollowedId] = useState<string>();
  const indexIn = ({ issues }: T, id: string | undefined) =>
    issues.findIndex((issue) => issue.id === id);

  let selectedId = selection.id;
  let tile =
    tiles.find(({ key }) => key === selection.key) ??
    tiles.find(({ issues }) => issues.length > 0) ??
    (tiles[0] as T | undefined);
  if (isLoaded && openId !== followedId) {
    setFollowedId(openId);
    const isHere = tile && indexIn(tile, openId) >= 0;
    const other = isHere ? tile : tiles.find((tile) => indexIn(tile, openId) >= 0);
    if (other) {
      tile = other;
      selectedId = openId;
    }
  }

  let index = tile ? indexIn(tile, selectedId) : -1;
  if (tile && index < 0) index = Math.min(selection.index, tile.issues.length - 1);
  const selected: Issue | undefined = tile?.issues[index];
  const isOther =
    tile?.key !== selection.key || selected?.id !== selection.id || index !== selection.index;
  // Before everything is loaded, the first list could be another one.
  if (isLoaded && selected && isOther) setSelection({ key: tile!.key, id: selected.id, index });

  /** Makes a list the current one and returns its selected issue. */
  function select(tile: SelectableTile, index = 0): Issue | undefined {
    const issue = tile.issues.at(index);
    setSelection({ key: tile.key, id: issue?.id, index: Math.max(tile.issues.indexOf(issue!), 0) });
    return issue;
  }

  return { tile, selected, index, select };
}
