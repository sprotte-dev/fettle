import { use, useMemo, type ComponentProps } from "react";
import type { KnownStatus } from "../backend";
import { BoardPage } from "../board/BoardPage";
import { MemoryContext } from "../shared/saved";
import { pageKey } from "../shared/useFilter";
import { ListPage } from "./ListPage";
import { useArrangement } from "./useArrangement";

interface Props extends Omit<ComponentProps<typeof ListPage>, "arranging"> {
  /** The order that the user has chosen. */
  statusOrder: KnownStatus[] | undefined;
}

/** A list the way the user has arranged it. A project can also be a board. */
export function ArrangedPage({ statusOrder, ...page }: Props) {
  const { list, savedFilter } = page;
  const memory = use(MemoryContext);
  const [saved, setArrangement] = useArrangement(list, savedFilter);
  const ownOrder = saved.isBoard || saved.group === "status" ? statusOrder : undefined;
  // The same arrangement with the statuses in another order is a new one.
  const arrangement = useMemo(() => ({ ...saved }), [saved, ownOrder]);

  function switchLayout() {
    // The selected issue comes into sight, wherever the other layout was the last time.
    memory.forgetScroll(pageKey(list, savedFilter?.id));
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
}
