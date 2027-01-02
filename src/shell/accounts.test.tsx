// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect, test } from "vitest";
import {
  backend,
  changeSession,
  ISSUES,
  openIssue,
  pause,
  SAM,
  SESSION,
  STATUSES,
  transfer,
  useBackend,
} from "../testing";

useBackend();

const OTHER = { ...SESSION, account: "sam other.atlassian.net", user: SAM };

/** Another site, where the same ID belongs to another issue, and opens that one. */
async function switchAccount(user: UserEvent) {
  const { length } = backend.askedForTabs;
  backend.issues = ISSUES.map((issue) => ({ ...issue, summary: `Other ${issue.id}` }));
  backend.contents = {};
  backend.drafts = {};
  await changeSession(OTHER);
  await user.click(await screen.findByRole("button", { name: "Skip" }));
  await user.keyboard("{Enter}");
  await screen.findByRole("heading", { name: "Other 2" });
  // The last thing that an open issue asks for. After that, it only reads what has changed.
  await waitFor(() => expect(backend.askedForTabs).toHaveLength(length + 1));
}

/** Everything that follows from the last answer of the backend. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

test("an edit that ends after a switch changes nothing in the other account", async () => {
  const user = await openIssue();
  const { promise, resume } = pause();
  backend.onSave = () => promise;
  await user.keyboard("s");
  await user.click(await screen.findByRole("option", { name: "Done" }));
  await waitFor(() => expect(backend.requests).toHaveLength(1));

  await switchAccount(user);
  const form = { text: "", status: STATUSES[2], before: null };
  backend.drafts = { "status:3 2": form };
  const before = backend.read.length;
  await resume();
  await settle();
  // It did arrive, but not in this account.
  expect(backend.issues).toMatchObject([{}, { id: "2", status: { name: "Done" } }, {}, {}]);
  expect(screen.getByRole("button", { name: /^Status/ }).textContent).toContain("In Progress");
  expect(backend.read).toHaveLength(before);
  expect(backend.drafts).toEqual({ "status:3 2": form });
});

test("an upload that ends after a switch changes nothing in the other account", async () => {
  const user = await openIssue();
  const { promise, resume } = pause();
  backend.onSend = () => promise;
  const name = "tea.txt";
  fireEvent.paste(document.body, { clipboardData: transfer([new File(["tea"], name)]) });
  await waitFor(() => expect(backend.attached).toEqual([["2", name, "tea"]]));

  await switchAccount(user);
  await user.keyboard("cOnly here");
  const before = backend.read.length;
  await resume();
  await settle();
  expect(backend.contents["2"].attachments).toHaveLength(1);
  expect(screen.queryByText(name)).toBeNull();
  expect(backend.read).toHaveLength(before);
  expect(screen.getByRole("textbox", { name: "Add a comment" }).textContent).toBe("Only here");

  // It is done, so its own account does not warn about it.
  await changeSession(SESSION);
  await screen.findAllByText("Other 2");
  expect(screen.queryByText(name)).toBeNull();
});

/** Copies everything in the text field and returns it. */
async function copyAll(user: UserEvent, field: HTMLElement) {
  const data = new Map<string, string>();
  await user.click(field);
  await user.keyboard("{Meta>}a{/Meta}");
  fireEvent.copy(field, {
    clipboardData: {
      clearData() {},
      setData: (type: string, text: string) => data.set(type, text),
    },
  });
  return {
    types: [...data.keys()],
    items: [],
    files: [],
    getData: (type: string) => data.get(type),
  };
}

test("a picture that was copied only gets into texts of the same account", async () => {
  const user = await openIssue();
  const field = () => screen.getByRole("textbox", { name: "Add a comment" });
  const pictures = () => field().querySelectorAll("[data-picture], .picture, img").length;
  await user.keyboard("cLook");
  const files = [new File(["tea"], "tea.png", { type: "image/png" })];
  fireEvent.paste(field(), { clipboardData: transfer(files) });
  await waitFor(() => expect(backend.attached).toHaveLength(1));
  const clipboardData = await copyAll(user, field());
  await user.keyboard("{Backspace}");
  expect(pictures()).toBe(0);
  fireEvent.paste(field(), { clipboardData });
  await waitFor(() => expect(pictures()).toBeGreaterThan(0));
  await waitFor(() => expect(backend.drafts["comment 2"]).toBeDefined());

  await switchAccount(user);
  await user.keyboard("c");
  fireEvent.paste(field(), { clipboardData });
  expect(field().textContent).toContain("Look");
  expect(pictures()).toBe(0);
  await user.keyboard("!");
  await waitFor(() => expect(backend.drafts["comment 2"]?.text).toContain("Look"));
  expect(JSON.stringify(backend.drafts["comment 2"])).not.toMatch(/media|fettlePicture/);
});
