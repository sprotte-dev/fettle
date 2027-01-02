import { use, useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import {
  checkLogin,
  checkSite,
  createToken,
  forgetLogin,
  logIn,
  usesToken,
  type LoginProblem,
  type Session,
} from "../backend";
import { moveDay, shortDay, toDay } from "../shared/dates";
import { DayPicker } from "../shared/DayPicker";
import { UnfinishedContext } from "../shared/drafts";
import { PickerButton } from "../shared/FormFields";
import { ExternalIcon } from "../shared/icons";
import { Popover, type Anchor } from "../shared/Popover";
import { announceLocal } from "../shared/saved";
import { COMPUTER, LOGIN_STORE } from "../shared/system";
import "./setup.css";

type Name = "site" | "email" | "token";

const MISSING: Record<Name, string> = {
  site: "Enter the address of your Jira site.",
  email: "Enter the email address of your Atlassian account.",
  token: "Enter an API token.",
};

const RENEW = "Renew your login";
/** How many days a token can last. Atlassian suggests it as well. */
const LIFETIME = 365;
const dayIn = (days: number) => moveDay(toDay(new Date()), { days });
/** Whether this can only be an API token of Atlassian. Nothing else goes to Jira unasked. */
const isToken = (text: string) => /^ATATT\S+$/.test(text.trim());

/** The whole window while nobody is logged in and no issue is saved. */
export function LoginPage({ session }: { session: Session }) {
  return (
    <main className="login-page">
      <div className="drag-region" data-tauri-drag-region />
      <LoginForm session={session} />
    </main>
  );
}

interface DialogProps {
  session: Session;
  /** Replaces the token of the same account before it expires. */
  isRenewal?: boolean;
  onClose: () => void;
}

/** Logs in again or switches the account, on top of the saved issues. */
export function LoginDialog(props: DialogProps) {
  return (
    <Popover
      label={props.isRenewal ? RENEW : "Log in"}
      className="sheet"
      isForm
      onClose={props.onClose}
    >
      <LoginForm {...props} />
    </Popover>
  );
}

/** Where the user logs in, without the token. */
interface Account {
  site: string;
  email: string;
}

/** Asks for the site and the email first, and then for a token. */
function LoginForm({
  session,
  isRenewal,
  onClose,
}: Omit<DialogProps, "onClose"> & { onClose?: () => void }) {
  const unfinished = use(UnfinishedContext);
  const form = useRef<HTMLFormElement>(null);
  const isOpen = useRef(false);
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<LoginProblem | { field: Name; message: string }>();
  /** Unsent changes of the current account. Set while the user decides whether to leave it. */
  const [leftBehind, setLeftBehind] = useState(0);
  // Another account starts with an empty form.
  const known = session.isRejected || isRenewal ? session : undefined;
  /** Missing during the first step. */
  const [account, setAccount] = useState<Account | undefined>(
    known?.site && known.email ? { site: known.site, email: known.email } : undefined,
  );
  /** Another account can be fine. */
  const isRejected =
    known !== undefined && account?.site === known.site && account?.email === known.email;
  const [expires, setExpires] = useState(() => dayIn(LIFETIME));
  const [dayPicker, setDayPicker] = useState<{ anchor: Anchor; error?: string }>();

  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
      void forgetLogin();
    };
  }, []);

  const focusStep = useEffectEvent(() => {
    if (problem?.field) return;
    const fields = [
      ...form.current!.querySelectorAll<HTMLInputElement>(".step:not([hidden]) input"),
    ];
    (fields.find(({ value }) => !value) ?? fields[0]).focus();
  });
  useEffect(() => focusStep(), [account]);
  useEffect(() => {
    if (!problem?.field) return;
    const field = form.current!.querySelector<HTMLInputElement>(`#login-${problem.field}`)!;
    field.focus();
    // The next token replaces this one.
    if (problem.field === "token") field.select();
  }, [problem]);

  function show(problem: LoginProblem | { field: Name; message: string }) {
    // Another site would be a switch, not a renewal.
    if (isRenewal && problem.field === "site") return setProblem({ ...problem, field: null });
    setProblem(problem);
    if (problem.field === "site") setAccount(undefined);
  }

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
    const read = (name: Name) => String(data.get(name)).trim();
    const step: Name[] = account ? ["token"] : ["site", "email"];
    const missing = step.find((name) => !read(name));
    if (missing) return show({ field: missing, message: MISSING[missing] });
    void run(async () => {
      if (!account) {
        const site = await checkSite(read("site"));
        // A token from before waits there for the user, who could not see it here.
        return setAccount({ site, email: read("email") });
      }
      const token = read("token");
      const isUsed = isRenewal && (await usesToken(token));
      if (!isOpen.current) return;
      if (isUsed) {
        const message = "Fettle already uses this token. Create a new one.";
        return show({ field: "token", message });
      }
      const count = await checkLogin(account.site, account.email, token, expires);
      if (!isOpen.current) return;
      if (count > 0) setLeftBehind(count);
      else await finish();
    });
  }

  function back() {
    setProblem(undefined);
    setAccount(undefined);
  }

  async function finish() {
    // Texts that are only in this window would end up nowhere.
    await unfinished.flushAll();
    if (!isOpen.current) return;
    await logIn();
    await announceLocal(null, "session");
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
        <h1>{isRenewal ? RENEW : known ? "Log in again" : "Log in to Jira"}</h1>
        <div className="step" hidden={account !== undefined}>
          <p className="muted">
            Fettle works with Jira Cloud and keeps your login in {LOGIN_STORE} of {COMPUTER}.
          </p>
          {field("site", "Jira site", {
            placeholder: "my-team.atlassian.net or any link to it",
            defaultValue: known?.site ? new URL(known.site).host : "",
          })}
          {field("email", "Email", { type: "email", defaultValue: known?.email ?? "" })}
        </div>
        <div className="step" hidden={!account}>
          <p className="muted">
            {isRenewal && session.tokenExpires
              ? `Your API token expires on ${shortDay(session.tokenExpires)}. Replace it with a new one, and everything stays as it is.`
              : isRejected
                ? "Jira does not accept your login any more. The API token may have expired."
                : "Jira lets Fettle in with an API token. It is like a password that only Fettle uses."}
          </p>
          <p className="account">{account && `${account.email}, ${new URL(account.site).host}`}</p>
          {/* The token field keeps the focus, so that pasting works right after the browser. */}
          <ol id="login-steps" onMouseDown={(event) => event.preventDefault()}>
            <li>
              <button
                type="button"
                className="link"
                onClick={() => {
                  form.current!.querySelector<HTMLElement>("#login-token")!.focus();
                  createToken().catch((error) => show({ field: null, message: String(error) }));
                }}
              >
                Open the token page <ExternalIcon />
              </button>{" "}
              and choose "Create API token", the one without scopes.
            </li>
            <li>
              Give it a name and an expiration date:{" "}
              <PickerButton
                className="link"
                aria-label={`Expiration date: ${shortDay(expires)}`}
                isLocked={isBusy}
                onOpen={(anchor) => setDayPicker({ anchor })}
              >
                {shortDay(expires)}
              </PickerButton>
              . Fettle reminds you before that day.
            </li>
            <li>Copy the token and paste it here. That logs you in.</li>
          </ol>
          {field("token", "API token", {
            type: "password",
            "aria-describedby":
              problem?.field === "token" ? "login-problem login-steps" : "login-steps",
            onPaste: (event) => {
              const text = event.clipboardData.getData("text");
              if (isBusy || !isToken(text)) return;
              event.preventDefault();
              // It replaces everything, so that nothing else goes along.
              event.currentTarget.value = text;
              form.current!.requestSubmit();
            },
          })}
        </div>
        {problem?.field === null && <Problem message={problem.message} />}
        <div className="buttons">
          {onClose && (
            <button type="button" onClick={onClose}>
              Cancel
            </button>
          )}
          {/* Another account would be a switch, not a renewal. */}
          {account && !isRenewal && (
            <button type="button" disabled={isBusy} onClick={back}>
              Back
            </button>
          )}
          <button type="submit" className="primary" aria-disabled={isBusy}>
            {isBusy ? "Checking" : account ? "Log in" : "Continue"}
          </button>
        </div>
      </form>
      {dayPicker && (
        <DayPicker
          label="Expiration date of the token"
          name="expiration date"
          value={expires}
          isRequired
          {...dayPicker}
          onEdit={() => setDayPicker({ anchor: dayPicker.anchor })}
          onChoose={(day) => {
            // At Atlassian, it can already be tomorrow.
            if (!day || day <= dayIn(0) || day > dayIn(LIFETIME + 1))
              return setDayPicker({ ...dayPicker, error: "A token lasts from 1 to 365 days." });
            setExpires(day);
            setDayPicker(undefined);
          }}
          onClose={() => setDayPicker(undefined)}
        />
      )}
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
                void forgetLogin();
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

export const unsentText = (count: number) => {
  const changes = count === 1 ? "1 change is" : `${count} changes are`;
  return `${changes} not in Jira yet. Fettle keeps unsent changes on ${COMPUTER}. When you return to this account, Fettle retries pending changes. Rejected changes need your attention.`;
};
