import { useActions, type ActionId } from "./actions";
import { tip } from "./Tooltip";
import "./Switch.css";

interface Option {
  name: string;
  tip: string;
  isShown: boolean;
}

interface Props {
  label: string;
  /** Changes from one to the other. */
  action: ActionId;
  options: [Option, Option];
}

/** Shows a page in one of two ways. */
export function ToolbarSwitch({ label, action, options }: Props) {
  const actions = useActions();
  return (
    <div className="switch toolbar-switch" role="group" aria-label={label}>
      {options.map(({ name, tip: text, isShown }) => (
        <button
          key={name}
          type="button"
          aria-pressed={isShown}
          {...(isShown ? undefined : tip(text, action))}
          onClick={() => !isShown && actions.run(action)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}
