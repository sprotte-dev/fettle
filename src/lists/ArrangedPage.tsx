import { use, type ComponentProps } from "react";
import { BoardPage } from "../board/BoardPage";
import { MemoryContext } from "../shared/saved";
import { pageKey } from "../shared/useFilter";
import type { Rank } from "./arrange";
import { ListPage } from "./ListPage";
import { useArrangement } from "./useArrangement";

type Props = Omit<ComponentProps<typeof ListPage>, "arranging"> & { rank: Rank };

/** A list the way the user has arranged it. A project can also be a board. */
export function ArrangedPage({ rank, ...page }: Props) {
  const { list, savedFilter } = page;
  const memory = use(MemoryContext);
  const [arrangement, setArrangement] = useArrangement(list, savedFilter);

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
        rank,
        onArrange: setArrangement,
        onSwitchLayout: list.kind === "project" ? switchLayout : undefined,
      }}
    />
  );
}
