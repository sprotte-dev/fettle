import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  about,
  readAutostart,
  setAutostart,
  type Autostart,
  type ListField,
  type Session,
  type SyncStatus,
} from "../backend";
import { shortDay } from "../shared/dates";
import { useListFields } from "../shared/listFields";
import { OWN_FIELDS, useMainFields } from "../shared/mainFields";
import { Popover } from "../shared/Popover";
import { useSaved } from "../shared/saved";
import { BACKGROUND, COMPUTER, LOGIN_STORE, STARTUP_SETTINGS } from "../shared/system";
import { appearance, chooseAppearance, type Appearance } from "./appearance";
import { useUpdates } from "./updates";
import { expiresSoon, lastDay, needsLogin } from "./useSession";
import "./setup.css";

const APPEARANCES: [Appearance, string][] = [
  ["system", "Like the system"],
  ["light", "Light"],
  ["dark", "Dark"],
];

interface Props {
  session: Session;
  sync: SyncStatus | undefined;
  /** How many of them the user has chosen. */
  projects: number;
  jiraFilters: number;
  /** All those that lists can show. */
  siteFields: ListField[] | undefined;
  /** Each of these opens instead of the settings. */
  onLogin: () => void;
  onRenewLogin: () => void;
  onLogOut: () => void;
  onProjects: () => void;
  onJiraFilters: () => void;
  onFields: () => void;
  onMainFields: () => void;
  onUpdate: () => void;
  onReport: () => void;
  onClose: () => void;
}

export function Settings(props: Props) {
  const { projects, jiraFilters, onProjects, onJiraFilters, onFields, onMainFields } = props;
  const { onUpdate, onReport, onClose } = props;
  const fields = useListFields();
  const { ids } = useMainFields();
  const known = [...OWN_FIELDS, ...(props.siteFields ?? [])];
  const mainFields = ids.flatMap((id) => known.find((field) => field.id === id)?.name ?? []);
  const { value: info } = useSaved({ key: "about", read: about, isAffected: () => false });
  return (
    <Popover label="Settings" className="sheet" onClose={onClose}>
      <div className="settings">
        <h1>Settings</h1>
        <section aria-label="Account">
          <h2>Account</h2>
          <Account {...props} />
        </section>
        <section aria-label="Sidebar">
          <h2>Sidebar</h2>
          <div className="line">
            <span>{counted(projects, "project", "projects")}</span>
            <button type="button" onClick={onProjects}>
              Choose projects
            </button>
          </div>
          <div className="line">
            <span>{counted(jiraFilters, "Jira filter", "Jira filters")}</span>
            <button type="button" onClick={onJiraFilters}>
              Choose Jira filters
            </button>
          </div>
        </section>
        <section aria-label="Lists and boards">
          <h2>Lists and boards</h2>
          <div className="line">
            <span>{fields.map(({ name }) => name).join(", ") || "No extra fields"}</span>
            <button type="button" onClick={onFields}>
              Choose fields
            </button>
          </div>
        </section>
        <section aria-label="Issues">
          <h2>Issues</h2>
          <div className="line">
            <span>{mainFields.join(", ") || "No main fields"}</span>
            <button type="button" onClick={onMainFields}>
              Choose main fields
            </button>
          </div>
        </section>
        <section aria-label="Appearance">
          <h2>Appearance</h2>
          <AppearanceChoice />
        </section>
        <AutostartSettings />
        <section aria-label="About">
          <h2>{info ? `Fettle ${info.version}` : "Fettle"}</h2>
          {info?.canUpdate && <UpdateSettings onUpdate={onUpdate} />}
          <p className="path">{info && `Your data is in ${info.database}`}</p>
          <div className="line">
            <span>Something does not work?</span>
            <button type="button" onClick={onReport}>
              Report a problem
            </button>
          </div>
        </section>
      </div>
    </Popover>
  );
}

function Account({ session, sync, onLogin, onRenewLogin, onLogOut }: Props) {
  const { user, login, site, email } = session;
  const tokenEnd = lastDay(session);
  const who = (
    <span>
      {user && <strong>{user.name}</strong>}
      <br />
      <span className="muted">
        {[email, site && new URL(site).host].filter(Boolean).join(", ")}
      </span>
    </span>
  );
  switch (login) {
    case "demo":
      return <p>This is made-up data. Nothing goes to Jira.</p>;
    case "environment":
      return (
        <>
          <div className="line">{who}</div>
          <p className="path">
            The login comes from FETTLE_SITE, FETTLE_EMAIL and FETTLE_TOKEN. Start Fettle without
            them to log in here.
          </p>
        </>
      );
    case "keychain":
      return (
        <>
          <div className="line">{who}</div>
          {needsLogin(session) ? (
            <p className="path">Jira does not accept this login any more.</p>
          ) : (
            tokenEnd && <p className="path">The API token expires on {shortDay(tokenEnd)}.</p>
          )}
          <div className="line">
            <span />
            {expiresSoon(session) && (
              <button type="button" onClick={onRenewLogin}>
                Renew your login
              </button>
            )}
            <button type="button" onClick={onLogin}>
              {needsLogin(session) ? "Log in again" : "Switch account"}
            </button>
            <button type="button" onClick={onLogOut}>
              Log out
            </button>
          </div>
        </>
      );
    default:
      return (
        <div className="line">
          <span>{sync?.error ?? (user ? user.name : `Waiting for ${LOGIN_STORE}`)}</span>
          {login !== "unknown" && (
            <button type="button" onClick={onLogin}>
              Log in
            </button>
          )}
        </div>
      );
  }
}

/** Shows nothing when this Fettle cannot do it. */
function AutostartSettings() {
  const [state, setState] = useState<Autostart>(null);
  const [error, setError] = useState<string>();
  /** Counts when the user begins a change and when it is done. */
  const changes = useRef(0);

  useEffect(() => {
    // The user may come back from the settings of the system, also with a click on the checkbox.
    const read = async () => {
      const before = changes.current;
      const state = await readAutostart().catch(() => undefined);
      if (state === undefined || changes.current !== before) return;
      setState(state);
      setError(undefined);
    };
    void read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);

  async function choose(isOn: boolean) {
    setError(undefined);
    changes.current++;
    try {
      setState(await setAutostart(isOn));
    } catch (error) {
      setError(String(error));
    }
    changes.current++;
  }

  if (!state) return null;
  const hint =
    state === "blocked"
      ? `This is turned off in ${STARTUP_SETTINGS}. Turn it on there.`
      : `Fettle then waits ${BACKGROUND}, without its window, and shows notifications.`;
  return (
    <section aria-label="Startup">
      <h2>Startup</h2>
      <div className="line">
        <label>
          <input
            type="checkbox"
            checked={state === "on"}
            disabled={state === "blocked"}
            onChange={(event) => choose(event.target.checked)}
          />
          Open Fettle when you log in to {COMPUTER}
        </label>
      </div>
      <p className="path" role="status">
        {error ?? hint}
      </p>
    </section>
  );
}

function UpdateSettings({ onUpdate }: { onUpdate: () => void }) {
  const { updates, isAutomatic, found } = useUpdates();
  const [result, setResult] = useState<string>();

  async function check() {
    setResult("Looking for a new version");
    try {
      const found = await updates.check();
      setResult(found ? undefined : "This is the latest version");
    } catch (error) {
      setResult(String(error));
    }
  }

  return (
    <>
      <div className="line">
        <label>
          <input
            type="checkbox"
            checked={isAutomatic}
            onChange={(event) => updates.choose(event.target.checked)}
          />
          Look for new versions once a day
        </label>
        {found ? (
          <button type="button" onClick={onUpdate}>
            Update to {found.version}
          </button>
        ) : (
          <button type="button" onClick={check}>
            Check now
          </button>
        )}
      </div>
      <p className="path" role="status">
        {result ?? "This asks GitHub and sends nothing about you or your Jira."}
      </p>
    </>
  );
}

function AppearanceChoice() {
  const [chosen, setChosen] = useState(appearance);

  function choose(value: Appearance) {
    chooseAppearance(value);
    setChosen(value);
  }

  /** Like the radio buttons of the system: one stop for Tab, the arrow keys choose. */
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const index = APPEARANCES.findIndex(([value]) => value === chosen) + step;
    const next = (index + APPEARANCES.length) % APPEARANCES.length;
    choose(APPEARANCES[next][0]);
    (event.currentTarget.children[next] as HTMLElement).focus();
  }

  return (
    <div className="line" role="radiogroup" aria-label="Appearance" onKeyDown={onKeyDown}>
      {APPEARANCES.map(([value, label]) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={value === chosen}
          tabIndex={value === chosen ? 0 : -1}
          onClick={() => choose(value)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

const counted = (count: number, one: string, many: string) =>
  count === 0 ? `No ${many}` : `${count} ${count === 1 ? one : many}`;
