// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { emit } from "@tauri-apps/api/event";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { expect, test } from "vitest";
import type { ListId, ProjectChoice, Session } from "../backend";
import { App } from "../shell/App";
import { moveDay, shortDay, toDay } from "../shared/dates";
import {
  backend,
  changeSession,
  finishSync,
  issue,
  ISSUES,
  ME,
  OTHER_ACCOUNT,
  renderApp,
  SAM,
  SESSION,
  useBackend,
} from "../testing";
import { applyAppearance } from "./appearance";

useBackend();

const LOGGED_OUT: Session = {
  ...SESSION,
  account: null,
  user: null,
  login: "missing",
  site: null,
  email: null,
};
const OTHER: Session = {
  ...SESSION,
  account: "sam other.atlassian.net",
  user: SAM,
  site: "https://other.atlassian.net",
  email: "sam@example.com",
};

async function renderLogin() {
  backend.session = LOGGED_OUT;
  const user = userEvent.setup();
  render(<App />);
  await screen.findByRole("heading", { name: "Log in to Jira" });
  return user;
}

async function fillInAccount(user: UserEvent) {
  await user.type(screen.getByLabelText("Jira site"), "my-team");
  await user.type(screen.getByLabelText("Email"), "sam@example.com{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("API token")));
}

async function fillIn(user: UserEvent) {
  await fillInAccount(user);
  await user.keyboard("secret{Enter}");
}

const TOKEN = "ATATT3xFfGF0_made-up=1234";
const dayIn = (days: number) => moveDay(toDay(new Date()), { days });

async function openSettings(user: UserEvent) {
  await user.keyboard("{Meta>},{/Meta}");
  return screen.findByRole("dialog", { name: "Settings" });
}

test("asks for the login, checks it and shows the issues without a restart", async () => {
  const user = await renderLogin();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Jira site")));
  expect(screen.queryByRole("navigation")).toBeNull();

  await fillInAccount(user);
  screen.getByText("sam@example.com, my-team.atlassian.net");
  await user.keyboard("secret{Enter}");

  await screen.findAllByRole("option");
  expect(backend.logins).toEqual([
    {
      site: "https://my-team.atlassian.net",
      email: "sam@example.com",
      token: "secret",
      tokenExpires: dayIn(365),
    },
  ]);
  expect(screen.queryByLabelText("API token")).toBeNull();
});

const project = (id: string, name: string, isChosen = false): ProjectChoice => ({
  id,
  key: name.toUpperCase(),
  name,
  isChosen,
  boards: [],
  releases: [],
});

test("asks for the projects after the first login, those with own issues first", async () => {
  backend.projects = [project("1", "Attic"), project("2", "Kitchen")];
  const kitchen = { id: "2", key: "KITCHEN", name: "Kitchen" };
  backend.issues = ISSUES.map((issue) => ({ ...issue, project: kitchen }));
  const user = await renderLogin();
  await fillIn(user);

  const dialog = await screen.findByRole("dialog", { name: "Choose your projects" });
  const names = () =>
    within(dialog)
      .getAllByRole("option")
      .map((option) => option.textContent);
  await waitFor(() => expect(names()).toEqual(["KitchenKITCHEN4 assigned to you", "AtticATTIC"]));
  within(dialog).getByRole("button", { name: "Skip" });

  // The list behind it cannot take the focus in a real browser.
  await user.type(within(dialog).getByRole("combobox"), "{Enter}");
  const sidebar = screen.getByRole("navigation", { name: "Lists" });
  await within(sidebar).findByRole("button", { name: /^Kitchen/ });
  within(dialog).getByRole("button", { name: "Done" }).focus();
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(backend.projects.map(({ isChosen }) => isChosen)).toEqual([false, true]);
});

test("keeps projects in place while choosing and skips assignment counts in searches", async () => {
  backend.projects = [project("1", "Attic"), project("2", "Kitchen"), project("3", "Tools")];
  backend.issues = [{ ...ISSUES[0], project: backend.projects[1] }];
  const user = await renderLogin();
  await fillIn(user);
  const dialog = await screen.findByRole("dialog", { name: "Choose your projects" });
  const names = () =>
    within(dialog)
      .getAllByRole("option")
      .map((option) => option.textContent);
  const before = ["KitchenKITCHEN1 assigned to you", "AtticATTIC", "ToolsTOOLS"];
  await waitFor(() => expect(names()).toEqual(before));

  backend.issues = ISSUES.map((issue) => ({ ...issue, project: backend.projects[2] }));
  await finishSync({ changed: { lists: [{ kind: "mine" }] } });
  expect(names()).toEqual(before);

  await user.type(within(dialog).getByRole("combobox"), "to");
  expect(names()).toEqual(["ToolsTOOLS"]);
});

test("does not ask for the projects again", async () => {
  backend.projects = [project("1", "Attic", true)];
  const user = await renderLogin();
  await fillIn(user);
  await screen.findAllByRole("option");
  await screen.findByRole("button", { name: /^Attic/ });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("does not ask for the projects at a normal start", async () => {
  backend.projects = [project("1", "Attic")];
  await renderApp();
  await act(() => new Promise((resolve) => setTimeout(resolve)));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("hides the token and opens the page that creates one", async () => {
  const user = await renderLogin();
  await fillInAccount(user);
  expect(screen.getByLabelText("API token").getAttribute("type")).toBe("password");

  await user.click(screen.getByRole("button", { name: "Open the token page" }));

  expect(backend.opened).toEqual(["https://id.atlassian.com/manage-profile/security/api-tokens"]);
  // The next thing is to paste the token.
  expect(document.activeElement).toBe(screen.getByLabelText("API token"));
});

test("says what is missing before it asks Jira", async () => {
  backend.onCheckSite = async () => {
    throw new Error("Nobody asked for the site yet.");
  };
  const user = await renderLogin();
  await user.type(screen.getByLabelText("Jira site"), "my-team{Enter}");

  screen.getByText("Enter the email address of your Atlassian account.");
  expect(document.activeElement).toBe(screen.getByLabelText("Email"));
  expect(backend.logins).toEqual([]);
});

test("logs in as soon as a token is pasted, but sends nothing else unasked", async () => {
  const user = await renderLogin();
  await fillInAccount(user);
  await user.paste("https://my-team.atlassian.net/browse/DEMO-1");
  expect(backend.logins).toEqual([]);

  // Not even together with a token that is already there.
  await user.clear(screen.getByLabelText("API token"));
  await user.keyboard(TOKEN);
  await user.paste("my-password");
  expect(backend.logins).toEqual([]);

  await user.paste(TOKEN);
  await screen.findAllByRole("option");
  expect(backend.logins).toEqual([expect.objectContaining({ token: TOKEN })]);
});

test("replaces a refused token with the next one", async () => {
  backend.onCheckLogin = async () => ({ field: "token", message: "Jira does not accept this." });
  const user = await renderLogin();
  await fillIn(user);
  await screen.findByText("Jira does not accept this.");

  backend.onCheckLogin = async () => undefined;
  await user.paste(TOKEN);
  await screen.findAllByRole("option");
  expect(backend.logins[1]).toEqual(expect.objectContaining({ token: TOKEN }));
});

test("looks for the site before it asks for a token", async () => {
  backend.onCheckSite = async () => ({ field: "site", message: "There is no such site." });
  const user = await renderLogin();
  await user.type(screen.getByLabelText("Jira site"), "my-taem");
  await user.type(screen.getByLabelText("Email"), "sam@example.com{Enter}");

  await screen.findByText("There is no such site.");
  expect(document.activeElement).toBe(screen.getByLabelText("Jira site"));
  screen.getByRole("button", { name: "Continue" });
});

test("goes back to the account and keeps the token", async () => {
  const user = await renderLogin();
  await fillInAccount(user);
  await user.keyboard("secret");
  await user.click(screen.getByRole("button", { name: "Back" }));
  await user.clear(screen.getByLabelText("Email"));
  await user.type(screen.getByLabelText("Email"), "me@example.com{Enter}");

  // Nothing goes to Jira before the user sees it again.
  const token = screen.getByLabelText("API token");
  await waitFor(() => expect(document.activeElement).toBe(token));
  expect(backend.logins).toEqual([]);
  await user.keyboard("{Enter}");
  await screen.findAllByRole("option");
  expect(backend.logins).toEqual([
    expect.objectContaining({ email: "me@example.com", token: "secret" }),
  ]);
});

test("remembers the day on which the token expires", async () => {
  const user = await renderLogin();
  await fillInAccount(user);
  await user.click(screen.getByRole("button", { name: /^Expiration date/ }));
  const picker = await screen.findByRole("dialog", { name: "Expiration date of the token" });
  const day = within(picker).getByRole("textbox");
  await user.type(day, "1.1.2020{Enter}");
  within(picker).getByText("A token lasts from 1 to 365 days.");
  await user.clear(day);
  expect(within(picker).queryByRole("alert")).toBeNull();
  await user.type(day, "in 30 days{Enter}");
  screen.getByRole("button", { name: `Expiration date: ${shortDay(dayIn(30))}` });

  await user.type(screen.getByLabelText("API token"), "secret{Enter}");
  await screen.findAllByRole("option");
  expect(backend.logins).toEqual([expect.objectContaining({ tokenExpires: dayIn(30) })]);
});

test("asks for the next token before the current one expires", async () => {
  backend.session = { ...SESSION, tokenExpires: dayIn(15) };
  const user = await renderApp();
  expect(screen.queryByRole("button", { name: "Renew your login" })).toBeNull();

  await changeSession({ tokenExpires: dayIn(14) });
  await user.click(await screen.findByRole("button", { name: "Renew your login" }));
  const dialog = await screen.findByRole("dialog", { name: "Renew your login" });
  within(dialog).getByRole("heading", { name: "Renew your login" });
  within(dialog).getByText(new RegExp(`expires on ${shortDay(dayIn(14))}`));
  within(dialog).getByText("demo@example.com, example.atlassian.net");
  expect(within(dialog).queryByRole("button", { name: "Back" })).toBeNull();
  expect(document.activeElement).toBe(within(dialog).getByLabelText("API token"));

  // The current one would expire just as soon.
  backend.token = TOKEN;
  await user.paste(TOKEN);
  await within(dialog).findByText("Fettle already uses this token. Create a new one.");
  expect(backend.logins).toEqual([]);
  backend.token = "";

  // Another site would be another account.
  backend.onCheckLogin = async () => ({ field: "site", message: "There is no such site." });
  await user.paste(TOKEN);
  await within(dialog).findByText("There is no such site.");
  expect(within(dialog).queryByRole("button", { name: "Continue" })).toBeNull();

  backend.onCheckLogin = async () => undefined;
  backend.nextSession = { ...SESSION, tokenExpires: dayIn(365) };
  expect(document.activeElement).toBe(within(dialog).getByLabelText("API token"));
  await user.paste(TOKEN);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("button", { name: "Renew your login" })).toBeNull();
});

test("offers the renewal in the settings, but not after the day has passed", async () => {
  backend.session = { ...SESSION, tokenExpires: dayIn(3) };
  const user = await renderApp();
  const settings = await openSettings(user);
  within(settings).getByText(`The API token expires on ${shortDay(dayIn(3))}.`);
  within(settings).getByRole("button", { name: "Renew your login" });

  // The token still works, so the day was wrong.
  await changeSession({ tokenExpires: dayIn(-1) });
  await waitFor(() =>
    expect(within(settings).queryByRole("button", { name: "Renew your login" })).toBeNull(),
  );
  expect(within(settings).queryByText(/^The API token expires/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Renew your login" })).toBeNull();
});

test("shows what is wrong next to the field and keeps what was typed", async () => {
  backend.onCheckLogin = async () => ({ field: "site", message: "There is no such site." });
  const user = await renderLogin();
  await fillIn(user);

  await screen.findByText("There is no such site.");
  const site = screen.getByLabelText<HTMLInputElement>("Jira site");
  expect(site.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(site);
  expect(screen.getByLabelText<HTMLInputElement>("API token").value).toBe("secret");

  backend.onCheckLogin = async () => ({ field: null, message: "Could not reach Jira." });
  await user.keyboard("{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("API token")));
  await user.keyboard("{Enter}");
  await screen.findByText("Could not reach Jira.");
  expect(site.getAttribute("aria-invalid")).toBe("false");
});

test("checks a login only once at a time", async () => {
  backend.onCheckLogin = () => new Promise(() => {});
  const user = await renderLogin();
  await fillIn(user);
  await user.keyboard("{Enter}");
  await user.click(screen.getByRole("button", { name: "Checking" }));

  expect(backend.logins).toHaveLength(1);
});

test("keeps the saved issues within reach when Jira refuses the login", async () => {
  const user = await renderApp();
  await changeSession({ isRejected: true });

  const dialog = await screen.findByRole("dialog", { name: "Log in" });
  within(dialog).getByRole("heading", { name: "Log in again" });
  expect(within(dialog).getByLabelText<HTMLInputElement>("Jira site").value).toBe(
    "example.atlassian.net",
  );
  expect(document.activeElement).toBe(within(dialog).getByLabelText("API token"));

  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await user.click(screen.getByText("Descale the kettle"));
  await screen.findByRole("heading", { name: "Descale the kettle" });

  await user.click(screen.getByRole("button", { name: "Log in" }));
  await user.type(screen.getByLabelText("API token"), "new{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // It is the same account, so everything stays where it was.
  screen.getByRole("heading", { name: "Descale the kettle" });
  expect(screen.queryByRole("button", { name: "Log in" })).toBeNull();
});

test("does not interrupt writing when Jira refuses the login", async () => {
  const user = await renderApp();
  await user.keyboard("{Enter}c");
  const editor = await screen.findByRole("textbox", { name: "Add a comment" });
  await user.type(editor, "Hello");
  await changeSession({ isRejected: true });

  await screen.findByRole("button", { name: "Log in" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(editor);
  expect(editor.textContent).toBe("Hello");
});

test("takes nothing along to another account", async () => {
  localStorage.setItem("arrangement:mine", JSON.stringify({ sort: "key", group: "assignee" }));
  const user = await renderApp();
  screen.getByText(ME.name, { selector: ".group *, .group" });
  await user.keyboard("f");
  await user.keyboard("kettle");
  await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(2));
  await user.click(screen.getAllByRole("option")[0]);
  await user.keyboard("c");
  await user.type(
    await screen.findByRole("textbox", { name: "Add a comment" }),
    "Only for the old one",
  );

  await user.keyboard("{Meta>},{/Meta}");
  await user.click(await screen.findByRole("button", { name: "Switch account" }));
  backend.nextSession = OTHER;
  await fillIn(user);
  backend.issues = [issue(9, "Water the plants", "toDo"), ...ISSUES];

  await user.click(await screen.findByRole("button", { name: "Skip" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await screen.findByText("Water the plants");
  expect(screen.getAllByRole("option")).toHaveLength(5);
  expect(screen.queryByRole("search")).toBeNull();
  expect(screen.queryByRole("article")).toBeNull();
  // The default order again.
  screen.getByText("In Progress", { selector: ".group *, .group" });
  expect(backend.drafts).toEqual({
    "comment 2": expect.objectContaining({ text: "Only for the old one" }),
  });

  // The old account finds its order again.
  await changeSession(SESSION);
  await screen.findByText(ME.name, { selector: ".group *, .group" });
});

test("shows nothing of another account that another process has just switched to", async () => {
  const user = await renderApp();
  backend.session = OTHER;
  backend.issues = ISSUES.map((issue) => ({ ...issue, summary: "Water the plants" }));
  // The window does not know about the switch yet.
  await finishSync({ changed: { lists: [{ kind: "mine" }] } });
  expect(screen.queryByText("Water the plants")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Current sprint" }));
  await screen.findAllByText(OTHER_ACCOUNT);
  expect(screen.queryByText("Water the plants")).toBeNull();

  await changeSession({});
  await screen.findAllByText("Water the plants");
  expect(screen.queryByText(OTHER_ACCOUNT)).toBeNull();
});

test("ignores a sync of another account", async () => {
  await renderApp();
  const before = backend.read.length;
  backend.issues = [issue(9, "Water the plants", "toDo"), ...ISSUES];
  const error = "Could not reach other.atlassian.net.";
  const lists: ListId[] = [{ kind: "mine" }];
  await finishSync({ account: OTHER.account!, changed: { lists } });
  await finishSync({ account: OTHER.account!, changed: null });
  await finishSync({ account: OTHER.account!, status: { lastSync: null, error } });
  expect(screen.queryByText(error)).toBeNull();
  expect(screen.queryByText("Water the plants")).toBeNull();
  expect(backend.read).toHaveLength(before);

  await finishSync({ changed: { lists } });
  await screen.findByText("Water the plants");
});

test("shows no status of a sync that still works with another account", async () => {
  await renderApp();
  const sync = (account: string, error: string) => {
    const status = { account, lastSync: null, error };
    return act(() => emit("sync", { account: SESSION.account, status, changed: null }));
  };
  await sync(SESSION.account!, "Jira is offline.");
  await screen.findByText("Jira is offline.");
  await sync(OTHER.account!, "The old login failed.");
  screen.getByText("Jira is offline.");
});

test("follows a switch by another process while the user is writing", async () => {
  const user = await renderApp();
  await user.keyboard("{Enter}");
  const comment = await screen.findByRole("textbox", { name: "Add a comment" });
  await user.type(comment, "Only for the old one");
  // This comes a moment after opening it, and would fail after the switch.
  await waitFor(() => expect(backend.kept).toEqual(["2"]));

  backend.issues = [issue(9, "Water the plants", "toDo"), ...ISSUES];
  await changeSession(OTHER);
  await screen.findByText("Water the plants");
  expect(screen.queryByRole("textbox", { name: "Add a comment" })).toBeNull();
  // It stays with the account it was written in.
  await waitFor(() =>
    expect(backend.drafts).toEqual({
      [`${SESSION.account} comment 2`]: expect.objectContaining({ text: "Only for the old one" }),
    }),
  );
});

test("shows the first sync although the window does not know the account yet", async () => {
  const { account, user: me } = SESSION;
  backend.session = { ...SESSION, account: null, user: null };
  backend.issues = [];
  render(<App />);
  await waitFor(() => expect(backend.visible).toEqual(["mine"]));
  const status = { lastSync: null, error: "Could not reach Jira." };
  await finishSync({ status });
  await screen.findByText("Could not reach Jira.");

  // The account is saved, but the window has not heard it yet.
  await finishSync({ account: account!, status: { lastSync: null, error: "Almost there." } });
  await screen.findByText("Almost there.");
  backend.issues = ISSUES;
  await changeSession({ account, user: me });
  await screen.findAllByRole("option");
  expect(screen.queryByText("Almost there.")).toBeNull();
});

test("asks before unsent changes stay behind", async () => {
  backend.changes = { waiting: 2, rejected: [] };
  backend.nextSession = OTHER;
  const user = await renderApp();
  await openSettings(user);
  await user.click(screen.getByRole("button", { name: "Switch account" }));
  await fillIn(user);

  await screen.findByText(/^2 changes are not in Jira yet.*Rejected changes need your attention/);
  expect(backend.session).toBe(SESSION);
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByLabelText<HTMLInputElement>("API token").value).toBe("secret");

  await user.click(screen.getByRole("button", { name: "Log in" }));
  await user.click(await screen.findByRole("button", { name: "Switch account" }));
  await waitFor(() => expect(backend.session).toBe(OTHER));
  // Nothing is chosen there yet.
  await screen.findByRole("dialog", { name: "Choose your projects" });
  expect(screen.queryByRole("dialog", { name: "Log in" })).toBeNull();
});

test("does not switch when the dialog was closed before Jira answered", async () => {
  let answer = () => {};
  backend.onCheckLogin = () => new Promise((resolve) => (answer = resolve));
  backend.nextSession = OTHER;
  const user = await renderApp();
  await openSettings(user);
  await user.click(screen.getByRole("button", { name: "Switch account" }));
  await fillIn(user);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await act(async () => answer());

  expect(backend.session).toBe(SESSION);
});

async function confirmLogOut(user: UserEvent) {
  await openSettings(user);
  await user.click(screen.getByRole("button", { name: "Log out" }));
  const dialog = await screen.findByRole("dialog", { name: "Log out?" });
  await user.click(within(dialog).getByRole("button", { name: "Log out" }));
  return dialog;
}

test("keeps the logout confirmation open until the draft is saved", async () => {
  let finish = () => {};
  backend.onSaveDraft = () => new Promise<void>((resolve) => (finish = resolve));
  const user = await renderApp();
  await user.keyboard("{Enter}c");
  await user.type(await screen.findByRole("textbox", { name: "Add a comment" }), "Hello");
  const dialog = await confirmLogOut(user);

  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  await user.click(dialog);
  expect(screen.getByRole("dialog")).toBe(dialog);
  expect(backend.session).toBe(SESSION);

  await act(async () => finish());
  await screen.findByRole("heading", { name: "Log in to Jira" });
  expect(backend.drafts["comment 2"].text).toBe("Hello");
});

test("stays with the account while a new issue could not be saved", async () => {
  const user = await renderApp();
  await user.keyboard("n");
  const summary = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Summary" });
  await waitFor(() => expect(summary.readOnly).toBe(false));
  await user.type(summary, "Kettle leaks");
  backend.draftError = "The disk is full";
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  const dialog = await confirmLogOut(user);

  await within(dialog).findByText("The unfinished issue could not be saved: The disk is full");
  expect(backend.session).toBe(SESSION);
});

test("stays with the account while a file is on its way", async () => {
  backend.onSend = () => new Promise(() => {});
  const user = await renderApp();
  await user.keyboard("{Enter}");
  await screen.findByRole("region", { name: "Activity" });
  await user.upload(screen.getByLabelText("Files to attach"), new File(["tea"], "menu.txt"));
  const dialog = await confirmLogOut(user);

  await within(dialog).findByText(/^menu.txt is still on its way to DEMO-2/);
  expect(backend.session).toBe(SESSION);
});

test("stays with the account while a text could not be saved", async () => {
  const user = await renderApp();
  await user.keyboard("{Enter}c");
  await user.type(await screen.findByRole("textbox", { name: "Add a comment" }), "Hello");
  backend.draftError = "The disk is full";
  const dialog = await confirmLogOut(user);

  await within(dialog).findByText(/could not be saved: The disk is full/);
  expect(backend.session).toBe(SESSION);
});

test("logs out after saying what stays", async () => {
  backend.changes = { waiting: 1, rejected: [] };
  const user = await renderApp();
  await openSettings(user);
  await user.click(screen.getByRole("button", { name: "Log out" }));
  const dialog = await screen.findByRole("dialog", { name: "Log out?" });
  within(dialog).getByText(/1 change is not in Jira yet.*on this Mac/);
  await user.click(within(dialog).getByRole("button", { name: "Log out" }));

  await screen.findByRole("heading", { name: "Log in to Jira" });
  expect(screen.queryByRole("navigation")).toBeNull();
});

test("shows the account, the version and where the data is", async () => {
  const user = await renderApp();
  const settings = await openSettings(user);

  within(settings).getByText("Demo Person");
  within(settings).getByText("demo@example.com, example.atlassian.net");
  await within(settings).findByText("Fettle 0.1.0");
  within(settings).getByText("Your data is in /Users/demo/fettle.db");
});

test("says when the login comes from the environment", async () => {
  backend.session = { ...SESSION, login: "environment" };
  const user = await renderApp();
  const settings = await openSettings(user);

  within(settings).getByText(/The login comes from FETTLE_SITE/);
  expect(within(settings).queryByRole("button", { name: "Log out" })).toBeNull();
  expect(within(settings).queryByRole("button", { name: "Switch account" })).toBeNull();
});

test("opens the settings from the menu of the app, but not over something else", async () => {
  const user = await renderApp();
  await act(() => emit("settings"));
  const settings = await screen.findByRole("dialog", { name: "Settings" });
  // The window and the menu can both get the key.
  await act(() => emit("settings"));
  await user.keyboard("{Meta>},{/Meta}");
  screen.getByRole("dialog", { name: "Settings" });
  fireEvent(settings, new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog")).toBeNull();

  await user.keyboard("{Meta>}k{/Meta}");
  await act(() => emit("settings"));
  screen.getByRole("dialog", { name: "Search" });
});

test("keeps the chosen appearance", async () => {
  const user = await renderApp();
  await openSettings(user);
  await user.click(screen.getByRole("radio", { name: "Light" }));
  await user.keyboard("{ArrowRight}");
  expect(screen.getByRole("radio", { name: "Dark" }).getAttribute("aria-checked")).toBe("true");
  expect(document.documentElement.style.colorScheme).toBe("dark");

  // Like after a restart.
  document.documentElement.style.colorScheme = "";
  applyAppearance();
  expect(document.documentElement.style.colorScheme).toBe("dark");

  await user.click(screen.getByRole("radio", { name: "Like the system" }));
  expect(document.documentElement.style.colorScheme).toBe("");
});

test("opens Fettle with the computer only if the user wants that", async () => {
  backend.autostart = "off";
  const user = await renderApp();
  const settings = within(await openSettings(user));
  const choice = await settings.findByRole<HTMLInputElement>("checkbox", {
    name: "Open Fettle when you log in to this Mac",
  });
  expect(choice.checked).toBe(false);
  await user.click(choice);
  await waitFor(() => expect(choice.checked).toBe(true));
  expect(backend.autostart).toBe("on");

  backend.onSetAutostart = () => {
    throw "macOS says no";
  };
  await user.click(choice);
  await settings.findByText("macOS says no");
  expect(choice.checked).toBe(true);

  backend.autostart = "blocked";
  fireEvent.focus(window);
  await settings.findByText(/turned off in System Settings/);
  expect(settings.queryByText("macOS says no")).toBeNull();
});

test("keeps a change that is newer than what was just read", async () => {
  backend.autostart = "off";
  const user = await renderApp();
  const settings = within(await openSettings(user));
  const choice = await settings.findByRole<HTMLInputElement>("checkbox", {
    name: /^Open Fettle when/,
  });

  let finish = () => {};
  backend.onReadAutostart = () => new Promise<void>((resolve) => (finish = resolve));
  fireEvent.focus(window);
  await user.click(choice);
  await waitFor(() => expect(choice.checked).toBe(true));
  await act(async () => finish());
  expect(choice.checked).toBe(true);
});

test("says where the system has turned off opening Fettle, and notices when that changes", async () => {
  backend.autostart = "blocked";
  const user = await renderApp();
  const settings = within(await openSettings(user));
  await settings.findByText(/turned off in System Settings/);
  const choice = settings.getByRole<HTMLInputElement>("checkbox", { name: /^Open Fettle when/ });
  expect(choice.disabled).toBe(true);

  backend.autostart = "on";
  fireEvent.focus(window);
  await waitFor(() => expect(choice.checked).toBe(true));
  expect(choice.disabled).toBe(false);
});

test("shows what a report contains, and only the user copies it", async () => {
  backend.diagnostics = "Fettle 0.1.0 (download)\nA sync failed: timeout";
  const user = await renderApp();
  await navigator.clipboard.writeText("before");
  const settings = await openSettings(user);
  await user.click(within(settings).getByRole("button", { name: "Report a problem" }));

  const dialog = await screen.findByRole("dialog", { name: "Report a problem" });
  const text = within(dialog).getByRole<HTMLTextAreaElement>("textbox", { name: "Diagnostics" });
  await waitFor(() => expect(text.value).toBe(backend.diagnostics));
  await user.click(within(dialog).getByRole("button", { name: "Open GitHub" }));
  // The address of a page can end up in the history of the browser and on other computers.
  expect(backend.opened).toEqual([
    "https://github.com/sprotte-dev/fettle/issues/new?template=problem.yml",
  ]);
  expect(await navigator.clipboard.readText()).toBe("before");

  await user.click(within(dialog).getByRole("button", { name: "Copy diagnostics" }));
  await within(dialog).findByText("Copied");
  expect(await navigator.clipboard.readText()).toBe(backend.diagnostics);
});

test("a report is possible without diagnostics", async () => {
  backend.diagnostics = new Error("Fettle does not answer");
  const user = await renderApp();
  const settings = await openSettings(user);
  await user.click(within(settings).getByRole("button", { name: "Report a problem" }));
  await screen.findByText("Fettle does not answer");
  const copy = screen.getByRole<HTMLButtonElement>("button", { name: "Copy diagnostics" });
  expect(copy.disabled).toBe(true);
  await user.click(screen.getByRole("button", { name: "Open GitHub" }));
  expect(backend.opened).toHaveLength(1);
});
