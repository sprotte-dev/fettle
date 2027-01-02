import { hasWatching } from "../backend";
import { ACTIONS, type ActionId } from "../shared/actions";
import { keyLabel } from "../shared/keys";
import { Popover } from "../shared/Popover";
import { useAccount, useSaved } from "../shared/saved";
import "./Shortcuts.css";

/** Every action with a key is in one of them. */
export const GROUPS: [string, ActionId[]][] = [
  [
    "Everywhere",
    [
      "search",
      "query",
      "create",
      "inbox",
      "mine",
      "sprint",
      "recent",
      "back",
      "forward",
      "newTab",
      "closeTab",
      "nextTab",
      "previousTab",
      "otherHalf",
      "separate",
      "projects",
      "jiraFilters",
      "sidebar",
      "settings",
      "shortcuts",
    ],
  ],
  [
    "Lists and boards",
    [
      "next",
      "previous",
      "first",
      "last",
      "tick",
      "tickAll",
      "open",
      "fullView",
      "openInTab",
      "openBeside",
      "preview",
      "close",
      "filter",
      "saveFilter",
      "arrange",
      "switchLayout",
      "chooseColumns",
      "chooseGroups",
      "addToDashboard",
    ],
  ],
  ["Inbox", ["read", "readAll", "switchUnread"]],
  [
    "Boards and dashboards",
    ["columnLeft", "columnRight", "cardLeft", "cardRight", "tileUp", "tileDown", "tileMenu"],
  ],
  [
    "Selected or open issue",
    [
      "status",
      "assignee",
      "priority",
      "labels",
      "due",
      "parent",
      "otherField",
      "moveIssues",
      "watch",
      "flag",
      "createSubtask",
      "copyKey",
      "copyLink",
      "copyBranch",
      "openInJira",
    ],
  ],
  [
    "Open issue",
    [
      "summary",
      "description",
      "comment",
      "reply",
      "editComment",
      "send",
      "switchActivity",
      "attach",
      "link",
      "openParent",
    ],
  ],
];

export function Shortcuts({ onClose }: { onClose: () => void }) {
  const account = useAccount();
  const { value: canWatch } = useSaved({
    key: "watching",
    read: () => hasWatching(account),
    isAffected: () => false,
  });
  return (
    <Popover label="Keyboard shortcuts" className="shortcuts" onClose={onClose}>
      <div className="shortcuts-content">
        <h1>Keyboard shortcuts</h1>
        <div className="groups">
          {GROUPS.map(([title, ids]) => (
            <section key={title} aria-label={title}>
              <h2>{title}</h2>
              <dl>
                {ids
                  .filter((id) => id !== "watch" || canWatch)
                  .map((id) => (
                    <div key={id}>
                      <dt>{ACTIONS[id].name}</dt>
                      <dd>
                        {ACTIONS[id].keys?.map((key) => (
                          <kbd key={key}>{keyLabel(key)}</kbd>
                        ))}
                      </dd>
                    </div>
                  ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </Popover>
  );
}
