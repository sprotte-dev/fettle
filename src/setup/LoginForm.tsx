import { use, useEffect, useRef, useState, type FormEvent } from "react";
import {
  checkLogin,
  createToken,
  forgetLogin,
  logIn,
  type LoginProblem,
  type Session,
} from "../backend";
import { UnfinishedContext } from "../shared/drafts";
import { ExternalIcon } from "../shared/icons";
import { Popover } from "../shared/Popover";
import { announceLocal } from "../shared/saved";
import "./setup.css";

type Name = "site" | "email" | "token";

const MISSING: Record<Name, string> = {
  site: "Enter the address of your Jira site.",
  email: "Enter the email address of your Atlassian account.",
  token: "Enter an API token.",
};

/** The whole window while nobody is logged in and no issue is saved. */
export function LoginPage({ session }: { session: Session }) {
  return (
    <main className="login-page">
      <div className="drag-region" data-tauri-drag-region />
      <LoginForm session={session} />
    </main>
  );
}

/** Logs in again or switches the account, on top of the saved issues. */
export function LoginDialog(props: { session: Session; onClose: () => void }) {
  return (
    <Popover label="Log in" className="sheet" isForm onClose={props.onClose}>
      <LoginForm {...props} />
    </Popover>
  );
}

function LoginForm({ session, onClose }: { session: Session; onClose?: () => void }) {
  const unfinished = use(UnfinishedContext);
  const form = useRef<HTMLFormElement>(null);
  const isOpen = useRef(false);
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<LoginProblem | { field: Name; message: string }>();
  /** Unsent changes of the current account. Set while the user decides whether to leave it. */
  const [leftBehind, setLeftBehind] = useState(0);
  // Another account starts with an empty form.
  const known = session.isRejected ? session : undefined;

  useEffect(() => {
    isOpen.current = true;
    const fields = [...form.current!.querySelectorAll("input")];
    fields.find(({ value }) => !value)?.focus();
    return () => {
      isOpen.current = false;
      forgetLogin();
    };
  }, []);

  function show(problem: LoginProblem | { field: Name; message: string }) {
    setProblem(problem);
    if (problem.field) form.current?.querySelector<HTMLElement>(`#login-${problem.field}`)?.focus();
  }

  /** Keeps the form from being used while something is on its way. */
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      if (!isOpen.current) return;
      setLeftBehind(0);
      show(isProblem(error) ? error : { field: null, message: String(error) });
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (isBusy) return;
    const data = new FormData(form.current!);
    const [site, email, token] = ["site", "email", "token"].map((name) =>
      String(data.get(name)).trim(),
    );
    const typed = { site, email, token };
    const missing = (Object.keys(typed) as Name[]).find((name) => !typed[name]);
    if (missing) return show({ field: missing, message: MISSING[missing] });
    run(async () => {
      const count = await checkLogin(site, email, token);
      if (!isOpen.current) return;
      if (count > 0) setLeftBehind(count);
      else await finish();
    });
  }

  async function finish() {
    // Texts that are only in this window would end up nowhere.
    await unfinished.flushAll();
    if (!isOpen.current) return;
    await logIn();
    await announceLocal("session");
    onClose?.();
  }

  const field = (name: Name, label: string, options: React.ComponentProps<"input">) => (
    <div className="field">
      <label htmlFor={`login-${name}`}>{label}</label>
      <input
        id={`login-${name}`}
        name={name}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        readOnly={isBusy}
        aria-invalid={problem?.field === name}
        aria-describedby={problem?.field === name ? "login-problem" : undefined}
        {...options}
      />
      {problem?.field === name && <Problem message={problem.message} />}
    </div>
  );

  return (
    <>
      {/* It stays, so that nothing typed is lost when the user decides against it. */}
      <form ref={form} className="login" noValidate hidden={leftBehind > 0} onSubmit={submit}>
        <h1>{known ? "Log in again" : "Log in to Jira"}</h1>
        <p className="muted">
          {known
            ? "Jira does not accept your login any more. The API token may have expired."
            : "Fettle works with Jira Cloud and keeps your login in the Keychain of this Mac."}
        </p>
        {field("site", "Jira site", {
          placeholder: "my-team.atlassian.net",
          defaultValue: known?.site ? new URL(known.site).host : "",
        })}
        {field("email", "Email", { type: "email", defaultValue: known?.email ?? "" })}
        {field("token", "API token", { type: "password" })}
        <button
          type="button"
          className="link"
          onClick={() =>
            createToken().catch((error) => show({ field: null, message: String(error) }))
          }
        >
          Create an API token <ExternalIcon />
        </button>
        <p className="help muted">
          A token is like a password that only Fettle uses. Create one without scopes on the page
          that opens, and paste it above.
        </p>
        {problem?.field === null && <Problem message={problem.message} />}
        <div className="buttons">
          {onClose && (
            <button type="button" onClick={onClose}>
              Cancel
            </button>
          )}
          <button type="submit" className="primary" aria-disabled={isBusy}>
            {isBusy ? "Checking" : "Log in"}
          </button>
        </div>
      </form>
      {leftBehind > 0 && (
        <div className="question">
          <h1>Switch the account?</h1>
          <p>{unsentText(leftBehind)}</p>
          <div className="buttons">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                setLeftBehind(0);
                forgetLogin();
              }}
            >
              Back
            </button>
            <button
              type="button"
              className="primary"
              autoFocus
              disabled={isBusy}
              onClick={() => run(finish)}
            >
              Switch account
            </button>
          </div>
        </div>
      )}
    </>
  );
}

const Problem = ({ message }: { message: string }) => (
  <p id="login-problem" className="problem" role="alert">
    {message}
  </p>
);

const isProblem = (error: unknown): error is LoginProblem =>
  typeof error === "object" && error !== null && "message" in error && "field" in error;

/** What happens to changes that Jira does not have yet when the user leaves the account. */
export const unsentText = (count: number) =>
  count === 1
    ? "1 change is not in Jira yet. It stays on this Mac and is sent when you return to your current account."
    : `${count} changes are not in Jira yet. They stay on this Mac and are sent when you return to your current account.`;
