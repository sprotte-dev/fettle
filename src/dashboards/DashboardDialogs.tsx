import type { Dashboard, Source } from "../backend";
import { Confirm } from "../shared/Confirm";
import { isSameName, NameDialog } from "../shared/NameDialog";
import { Picker, type Choice } from "../shared/Picker";
import { addTile, hasSource, toggleTile } from "./layout";
import type { ChangeDashboard, ChangeDashboards } from "./useDashboards";

/** What the user wants to do with a dashboard. */
export type DashboardTask =
  /** `source` is the first list on it. */
  | { kind: "create"; source?: Source }
  | { kind: "rename"; dashboard: Dashboard }
  | { kind: "delete"; dashboard: Dashboard }
  | { kind: "add"; source: Source; hasUnsaved: boolean };

interface Props {
  task: DashboardTask;
  /** The name of what is on the screen. */
  title: string;
  dashboards: Dashboard[];
  onChange: ChangeDashboards;
  onChangeOne: ChangeDashboard;
  /** The user wants a new one instead of those they have. */
  onCreate: (source: Source) => void;
  onCreated: (id: string) => void;
  onDeleted: (id: string) => void;
  /** Says what has happened to a list that is not on the screen. */
  onTell: (text: string) => void;
  onClose: () => void;
}

export function DashboardDialog(props: Props) {
  const { task, dashboards, onChange, onChangeOne, onClose } = props;
  switch (task.kind) {
    case "add":
      return <AddToDashboard {...props} task={task} />;
    case "delete": {
      const { id, name } = task.dashboard;
      return (
        <Confirm
          title={`Delete "${name}"?`}
          text="Only the dashboard is deleted. Its lists and their issues stay."
          action="Delete"
          onConfirm={async () => {
            onChange((dashboards) => dashboards.filter((dashboard) => dashboard.id !== id));
            props.onDeleted(id);
          }}
          onClose={onClose}
        />
      );
    }
    default: {
      const known = task.kind === "rename" ? task.dashboard : undefined;
      const isTaken = (typed: string) =>
        dashboards.some(({ id, name }) => id !== known?.id && isSameName(name, typed));
      return (
        <NameDialog
          title={known ? "Rename dashboard" : "New dashboard"}
          name={known?.name}
          action={() => (known ? "Rename" : "Create")}
          check={(typed) =>
            isTaken(typed) ? "Another dashboard has this name already." : undefined
          }
          onSave={(name) => {
            if (known) return onChangeOne(known.id, (dashboard) => ({ ...dashboard, name }));
            const id = String(Date.now());
            const empty: Dashboard["columns"] = [[], []];
            const columns = "source" in task && task.source ? addTile(empty, task.source) : empty;
            onChange((dashboards) => [...dashboards, { id, name, columns }]);
            props.onCreated(id);
          }}
          onClose={onClose}
        />
      );
    }
  }
}

function AddToDashboard(props: Props & { task: Extract<DashboardTask, { kind: "add" }> }) {
  const { source, hasUnsaved } = props.task;
  const choices: Choice<Dashboard | undefined>[] = props.dashboards.map((dashboard) => ({
    id: dashboard.id,
    label: dashboard.name,
    isChosen: hasSource(dashboard.columns, source),
    value: dashboard,
  }));
  return (
    <Picker
      label="Add to dashboard"
      placeholder={`Add "${props.title}" to a dashboard`}
      choices={[
        ...choices,
        { id: "new", label: "New dashboard", value: undefined },
      ]}
      note={
        hasUnsaved ? "Without your unsaved changes. To add them as well, save the filter first." : undefined
      }
      empty=""
      onChoose={(chosen) => {
        if (!chosen) return props.onCreate(source);
        props.onChangeOne(chosen.id, (dashboard) => ({
          ...dashboard,
          columns: toggleTile(dashboard.columns, source),
        }));
        const done = hasSource(chosen.columns, source) ? "Removed from" : "Added to";
        props.onTell(`${done} ${chosen.name}`);
        props.onClose();
      }}
      onClose={props.onClose}
    />
  );
}
