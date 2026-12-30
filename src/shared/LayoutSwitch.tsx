import { useActions } from "./actions";
import { tip } from "./Tooltip";
import "./Switch.css";

/** Shows a project as rows or as columns. */
export function LayoutSwitch({ isBoard }: { isBoard: boolean }) {
  const actions = useActions();
  const layout = (name: string, isShown: boolean) => (
    <button
      type="button"
      aria-pressed={isShown}
      {...(isShown ? undefined : tip(`Show as ${name.toLowerCase()}`, "switchLayout"))}
      onClick={() => !isShown && actions.run("switchLayout")}
    >
      {name}
    </button>
  );
  return (
    <div className="switch layout-switch" role="group" aria-label="Layout">
      {layout("List", !isBoard)}
      {layout("Board", isBoard)}
    </div>
  );
}
