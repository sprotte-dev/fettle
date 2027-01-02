import { ToolbarSwitch } from "./ToolbarSwitch";

/** Shows a project as rows or as columns. */
export const LayoutSwitch = ({ isBoard }: { isBoard: boolean }) => (
  <ToolbarSwitch
    label="Layout"
    action="switchLayout"
    options={[
      { name: "List", tip: "Show as list", isShown: !isBoard },
      { name: "Board", tip: "Show as board", isShown: isBoard },
    ]}
  />
);
