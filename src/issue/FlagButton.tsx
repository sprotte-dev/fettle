import { useActions } from "../shared/actions";
import { FlagIcon } from "../shared/FlagIcon";
import { EmptyFlagIcon } from "../shared/icons";
import { tip } from "../shared/Tooltip";

export function FlagButton({ isFlagged }: { isFlagged: boolean }) {
  const actions = useActions();
  const text = isFlagged ? "Remove flag" : "Flag as impediment";
  return (
    <button
      type="button"
      className={isFlagged ? "flagged" : "icon-button"}
      aria-label={isFlagged ? `Flagged, ${text.toLowerCase()}` : text}
      {...tip(text, "flag")}
      onClick={() => actions.run("flag", actions.parts.panel?.issue)}
    >
      {isFlagged ? (
        <>
          <FlagIcon isDecoration /> <span>Flagged</span>
        </>
      ) : (
        <EmptyFlagIcon />
      )}
    </button>
  );
}
