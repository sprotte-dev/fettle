import type { Watching } from "../backend";
import { useActions } from "../shared/actions";
import { WatchIcon } from "../shared/icons";
import { tip } from "../shared/Tooltip";

function watchers(count: number) {
  if (count === 0) return "nobody watches this yet";
  return count === 1 ? "1 person watches this" : `${count} people watch this`;
}

export function WatchButton({ watching: { isWatching, count } }: { watching: Watching }) {
  const actions = useActions();
  const text = `${isWatching ? "Stop watching" : "Watch"} (${watchers(count)})`;
  return (
    <button
      type="button"
      className="icon-button watch"
      aria-label={text}
      data-watching={isWatching || undefined}
      {...tip(text, "watch")}
      onClick={() => actions.run("watch", actions.parts.panel?.issue)}
    >
      <WatchIcon />
      {count > 0 && count}
    </button>
  );
}
