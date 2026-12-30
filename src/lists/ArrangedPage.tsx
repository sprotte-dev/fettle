import { memo, use, useMemo, type ComponentProps } from "react";
import type { KnownStatus } from "../backend";
import { BoardPage } from "../board/BoardPage";
import { MemoryContext } from "../shared/saved";
import { pageKey } from "../shared/useFilter";
import { ListPage } from "./ListPage";
import { useArrangement } from "./useArrangement";

type Pages = ComponentProps<typeof ListPage> & ComponentProps<typeof BoardPage>;

interface Props extends Omit<Pages, "arranging"> {
  /** The order that the user has chosen. */
  statusOrder: KnownStatus[] | undefined;
}

/** A list the way the user has arranged it. A project can also be a board. */
export const ArrangedPage = memo(function ArrangedPage({ statusOrder, ...page }: Props) {
  const { list, savedFilter, rank } = page;
  const id = pageKey(list, savedFilter?.id);
  const memory = use(MemoryContext);
  const [saved, setArrangement] = useArrangement(list, savedFilter);
  const isByStatus = saved.isBoard || saved.group === "status";
  const ownOrder = isByStatus ? statusOrder : undefined;
  // The same arrangement with the statuses in another order is a new one.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  const arrangement = useMemo(() => ({ ...saved }), [saved, ownOrder]);

  // After its groups have moved, a page shows the selected issue instead of its old place.
  const rankKey = `rank:${id}`;
  if (memory.places.get(rankKey) !== rank) {
    if (isByStatus) memory.forgetScroll(id);
    memory.places.set(rankKey, rank);
  }

  function switchLayout() {
    // The selected issue comes into sight, wherever the other layout was the last time.
    memory.forgetScroll(id);
    setArrangement({ ...arrangement, isBoard: !arrangement.isBoard });
  }

  const Page = arrangement.isBoard ? BoardPage : ListPage;
  return (
    <Page
      {...page}
      arranging={{
        arrangement,
        onArrange: setArrangement,
        onSwitchLayout: list.kind === "project" ? switchLayout : undefined,
      }}
    />
  );
});
