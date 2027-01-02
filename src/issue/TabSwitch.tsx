import "../shared/Switch.css";
import type { ShownTab } from "./MoreFields";

interface Props {
  first: string;
  others: ShownTab[];
  /** The name of the tab, or `undefined` for the first one. */
  shown: string | undefined;
  onShow: (name: string | undefined) => void;
}

/** Shows the fields of another tab instead of the description, like Jira's own page. */
export function TabSwitch({ first, others, shown, onShow }: Props) {
  const tab = (label: string, name?: string) => (
    <button
      key={name ?? ""}
      type="button"
      aria-pressed={shown === name}
      onClick={() => onShow(name)}
    >
      {label}
    </button>
  );
  return (
    <div className="switch tab-switch" role="group" aria-label="Tabs of fields">
      {tab(first)}
      {others.map(({ name }) => tab(name, name))}
    </div>
  );
}
