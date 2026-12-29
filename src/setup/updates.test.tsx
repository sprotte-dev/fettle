// @vitest-environment jsdom
import { act, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { backend, renderApp, useBackend } from "../testing";
import { Updates } from "./updates";

useBackend();
afterEach(() => {
  vi.useRealTimers();
});

const NEW = { version: "0.3.0", notes: "Boards are faster.\n\n- Hide columns\n- New icons" };
const HOUR = 60 * 60 * 1000;

function release() {
  backend.canUpdate = true;
  backend.newVersion = NEW;
}

async function openUpdate(user: UserEvent) {
  await user.click(await screen.findByRole("button", { name: "Update to 0.3.0" }));
  return screen.findByRole("dialog", { name: "New version" });
}

const updateButton = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: "Update and restart" });

test("a version that is no release never asks GitHub", async () => {
  backend.newVersion = NEW;
  const user = await renderApp();
  await user.keyboard("{Meta>},{/Meta}");
  await screen.findByText("Fettle 0.1.0");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /Update to/ })).toBeNull();
  expect(backend.updateChecks).toBe(0);
});

test("says what is new, and saves unfinished texts before it installs", async () => {
  release();
  const events: string[] = [];
  backend.onSaveDraft = () => events.push("draft");
  backend.onInstall = () => {
    events.push("install");
    return new Promise(() => {});
  };
  let finish = () => {};
  backend.onDownload = (onProgress) => {
    onProgress(40);
    return new Promise<void>((resolve) => (finish = resolve));
  };
  const user = await renderApp();
  await user.keyboard("{Enter}c");
  await user.type(await screen.findByRole("textbox", { name: "Add a comment" }), "Hello");
  const dialog = await openUpdate(user);
  within(dialog).getByRole("heading", { name: "Fettle 0.3.0" });
  within(dialog).getByText("Boards are faster.");
  expect(within(dialog).getAllByRole("listitem").map((item) => item.textContent?.trim())).toEqual([
    "Hide columns",
    "New icons",
  ]);

  await user.click(updateButton(dialog));
  await within(dialog).findByText("40 %");
  expect(events).not.toContain("install");
  await act(async () => finish());

  await within(dialog).findByText("Restarting");
  await waitFor(() => expect(events.at(-1)).toBe("install"));
  expect(events).toContain("draft");
});

test("does not restart while a file is on its way", async () => {
  release();
  const onInstall = vi.fn();
  backend.onInstall = onInstall;
  backend.onSend = () => new Promise(() => {});
  const user = await renderApp();
  await user.keyboard("{Enter}");
  await screen.findByRole("region", { name: "Comments" });
  await user.upload(screen.getByLabelText("Files to attach"), new File(["tea"], "menu.txt"));
  const dialog = await openUpdate(user);
  await user.click(updateButton(dialog));

  await within(dialog).findByText(/^menu.txt is still on its way to DEMO-2/);
  expect(within(dialog).queryByRole("button", { name: "Download it yourself" })).toBeNull();
  expect(onInstall).not.toHaveBeenCalled();
});

test("closing the dialog during the download installs nothing", async () => {
  release();
  const onInstall = vi.fn();
  backend.onInstall = onInstall;
  let finish = () => {};
  backend.onDownload = () => new Promise<void>((resolve) => (finish = resolve));
  const user = await renderApp();
  const dialog = await openUpdate(user);
  await user.click(updateButton(dialog));
  await user.click(within(dialog).getByRole("button", { name: "Not now" }));
  await act(async () => finish());

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onInstall).not.toHaveBeenCalled();
  screen.getByRole("button", { name: "Update to 0.3.0" });
});

test("another look at GitHub waits until the user has decided", async () => {
  vi.useFakeTimers();
  backend.canUpdate = true;
  backend.newVersion = NEW;
  const updates = new Updates();
  const stop = updates.start();
  await vi.advanceTimersByTimeAsync(HOUR);
  const release = updates.hold();
  backend.newVersion = null;
  await vi.advanceTimersByTimeAsync(48 * HOUR);
  expect(updates.current().found).toEqual(NEW);

  release();
  await vi.advanceTimersByTimeAsync(HOUR);
  expect(updates.current().found).toBeUndefined();
  stop();
});

test("a wrong clock does not stop the daily look", async () => {
  backend.canUpdate = true;
  localStorage.setItem("updates", JSON.stringify({ checked: Date.now() + 90 * 24 * HOUR }));
  await renderApp();
  await waitFor(() => expect(backend.updateChecks).toBe(1));
});

test("a refused package offers no other way to install it", async () => {
  release();
  backend.onDownload = () => {
    throw "The new version could not be downloaded: The signature is wrong";
  };
  const user = await renderApp();
  const dialog = await openUpdate(user);
  await user.click(updateButton(dialog));

  await within(dialog).findByText(/The signature is wrong/);
  expect(within(dialog).queryByRole("button", { name: "Download it yourself" })).toBeNull();
});

test("offers the download when Fettle cannot replace itself", async () => {
  release();
  backend.onInstall = () => {
    throw "Fettle could not replace itself: The disk is full";
  };
  const user = await renderApp();
  const dialog = await openUpdate(user);
  await user.click(updateButton(dialog));

  await within(dialog).findByText(/The disk is full/);
  await user.click(within(dialog).getByRole("button", { name: "Download it yourself" }));
  expect(backend.opened).toEqual(["https://github.com/sprotte-dev/fettle/releases/latest"]);
  // The user can try again.
  expect(updateButton(dialog).getAttribute("aria-disabled")).toBe("false");
});

test("the settings look right away and can turn the daily look off", async () => {
  backend.canUpdate = true;
  const user = await renderApp();
  await user.keyboard("{Meta>},{/Meta}");
  await user.click(await screen.findByRole("button", { name: "Check now" }));
  await screen.findByText("This is the latest version");
  backend.newVersion = new Error("There is no connection");
  await user.click(screen.getByRole("button", { name: "Check now" }));
  await screen.findByText("There is no connection");

  await user.click(screen.getByRole("checkbox", { name: "Look for new versions once a day" }));
  expect(new Updates().current().isAutomatic).toBe(false);
});

test("asks once a day, also across restarts, and sooner only after a failure", async () => {
  vi.useFakeTimers();
  backend.canUpdate = true;
  /** Fettle runs for some hours and is closed again. */
  const run = async (hours: number, updates = new Updates()) => {
    const stop = updates.start();
    await vi.advanceTimersByTimeAsync(hours * HOUR);
    stop();
  };

  await run(2);
  await run(2);
  expect(backend.updateChecks).toBe(1);
  await run(21);
  expect(backend.updateChecks).toBe(2);

  backend.newVersion = new Error("There is no connection");
  await run(26);
  expect(backend.updateChecks).toBeGreaterThan(3);

  // A known version has to be there again after a restart.
  backend.newVersion = NEW;
  await run(1);
  const restarted = new Updates();
  await run(0, restarted);
  expect(restarted.current().found).toEqual(NEW);

  const { updateChecks } = backend;
  restarted.choose(false);
  await run(72);
  expect(backend.updateChecks).toBe(updateChecks);
});
