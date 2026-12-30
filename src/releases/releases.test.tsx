// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { Release } from "../backend";
import { toDay } from "../shared/dates";
import { backend, makeRelease, renderApp, SYNCED, useBackend } from "../testing";

useBackend();

const WINTER: Release = {
  ...makeRelease("Winter"),
  date: "2099-01-31",
  description: "Tea for the cold months.",
  issues: { toDo: 5, inProgress: 3, done: 12 },
};
const SPRING = makeRelease("Spring");
const AUTUMN = { ...makeRelease("Autumn"), isReleased: true, date: "2026-10-01" };
const SUMMER = { ...makeRelease("Summer"), isArchived: true };

beforeEach(() => {
  backend.projects = [
    {
      id: "1",
      key: "KITCHEN",
      name: "Kitchen",
      isChosen: true,
      boards: [],
      releases: [SUMMER, AUTUMN, SPRING, WINTER],
    },
  ];
  // The first one is done, the others are not.
  backend.lists = { "release:Winter": ["1", "2", "3"] };
});

const main = () => within(screen.getByRole("main"));
const rows = () =>
  [...document.querySelectorAll(".release-row .name")].map(({ textContent }) => textContent);
const row = (name: string) => main().getByRole("button", { name: new RegExp(`^${name}`) });
const sheet = async (name: string) => within(await screen.findByRole("dialog", { name }));

async function openReleases() {
  const user = await renderApp();
  const sidebar = within(screen.getByRole("navigation", { name: "Lists" }));
  await user.click(await sidebar.findByRole("button", { name: /^Releases/ }));
  await main().findByRole("heading", { name: /Kitchen releases/ });
  return user;
}

async function openRelease(name: string) {
  const user = await openReleases();
  await user.click(row(name));
  await main().findByRole("region", { name: `About ${name}` });
  return user;
}

async function choose(user: UserEvent, name: string, item: string) {
  fireEvent.contextMenu(row(name));
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

test("shows the releases of a project by status and opens one with the keyboard", async () => {
  const user = await openReleases();
  expect(rows()).toEqual(["Winter", "Spring", "Autumn"]);
  within(row("Winter")).getByText("12 of 20 done");
  await user.click(main().getByRole("button", { name: /Archived/ }));
  expect(rows()).toEqual(["Winter", "Spring", "Autumn", "Summer"]);

  row("Winter").focus();
  await user.keyboard("j");
  expect(document.activeElement).toBe(row("Spring"));
  await user.keyboard("k{Enter}");
  await waitFor(() => expect(main().getAllByRole("option")).toHaveLength(3));
  main().getByText("Tea for the cold months.");
  // Counted from the issues, which know the user's own changes.
  main().getByText("1 of 3 done");
  // The overview has the name and the dates of the release.
  expect(backend.visible).toEqual(["releases:1", "release:Winter"]);
});

test("uses the numbers of Jira until all issues are here", async () => {
  backend.states["release:Winter"] = { ...SYNCED, isShortened: true };
  await openRelease("Winter");
  main().getByText("12 of 20 done");
});

test("tells a project without releases from one that is not loaded", async () => {
  backend.projects[0].releases = [];
  backend.states["releases:1"] = { ...SYNCED, synced: null, error: "No connection" };
  const user = await openReleases();
  await main().findByText("The releases could not be loaded");
  main().getByText("No connection");
  expect(main().queryByText("No releases yet")).toBeNull();
  await user.click(main().getByRole("button", { name: "New release" }));
  await sheet("New release");
});

test("creates a release", async () => {
  const user = await openReleases();
  await user.click(main().getByRole("button", { name: "New release" }));
  const dialog = await sheet("New release");
  const create = dialog.getByRole("button", { name: "Create" });
  expect(create.getAttribute("aria-disabled")).toBe("true");

  await user.type(dialog.getByLabelText("Name"), "winter");
  await user.click(create);
  expect(dialog.getByRole("alert").textContent).toContain("already has a release");

  await user.clear(dialog.getByLabelText("Name"));
  await user.type(dialog.getByLabelText("Name"), " Easter ");
  await user.click(dialog.getByRole("button", { name: /^Release date/ }));
  await user.type(
    await screen.findByRole("textbox", { name: "Release date" }),
    "2099-04-12{Enter}",
  );
  await user.click(create);
  await waitFor(() => expect(rows()).toContain("Easter"));
  expect(backend.requests).toEqual([
    ["create_release", "1", { name: "Easter", description: "", start: null, date: "2099-04-12" }],
  ]);
  await screen.findByText("Created Easter");
});

test("sends only what was edited and keeps it when Jira refuses", async () => {
  const user = await openReleases();
  backend.onChangeRelease = () => {
    throw "You are not allowed to do this.";
  };
  await choose(user, "Winter", "Edit");
  const dialog = await sheet("Edit Winter");
  await user.type(dialog.getByLabelText("Name"), " 2099");
  await user.click(dialog.getByRole("button", { name: /^Release date/ }));
  await user.click(await screen.findByRole("button", { name: "Remove release date" }));
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await dialog.findByText(/You are not allowed/);
  expect(dialog.getByLabelText<HTMLInputElement>("Name").value).toBe("Winter 2099");

  backend.onChangeRelease = () => undefined;
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(rows()).toContain("Winter 2099"));
  expect(backend.requests.at(-1)).toEqual([
    "change_release",
    "Winter",
    { name: "Winter 2099", date: null },
  ]);

  // Without a change, there is nothing that Jira could refuse.
  const count = backend.requests.length;
  await choose(user, "Winter 2099", "Edit");
  await user.click((await sheet("Edit Winter 2099")).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(backend.requests).toHaveLength(count);
});

test("releases, moves the open issues and takes it back", async () => {
  const user = await openRelease("Winter");
  await user.click(main().getByRole("button", { name: "Release" }));
  const dialog = await sheet("Release Winter");
  await dialog.findByText("2 issues are not resolved yet.");
  await user.click(dialog.getByRole("button", { name: /^These issues/ }));
  await user.click(await screen.findByRole("option", { name: "Move to Spring" }));
  await user.click(dialog.getByRole("button", { name: "Release" }));

  await main().findByRole("button", { name: "Unrelease" });
  const today = toDay(new Date());
  expect(backend.requests).toEqual([
    ["change_release", "Winter", { isReleased: true, date: today, moveOpenTo: "Spring" }],
  ]);
  await waitFor(() => expect(main().getAllByRole("option")).toHaveLength(1));
  main().getByText("1 of 1 done");

  await user.click(main().getByRole("button", { name: "Unrelease" }));
  await main().findByText("Unreleased");
  expect(backend.requests.at(-1)).toEqual(["change_release", "Winter", { isReleased: false }]);
});

test("archives a release, which can only be brought back or deleted then", async () => {
  const user = await openReleases();
  await choose(user, "Autumn", "Archive");
  await waitFor(() => expect(rows()).toEqual(["Winter", "Spring"]));
  await user.click(main().getByRole("button", { name: /Archived/ }));
  fireEvent.contextMenu(row("Autumn"));
  const items = await screen.findAllByRole("menuitem");
  expect(items.map(({ textContent }) => textContent.trim())).toEqual(["Unarchive", "Delete"]);
  await user.click(items[0]);
  // It is still released.
  await waitFor(() =>
    expect(
      within(main().getByRole("region", { name: "Released" })).getByText("Autumn"),
    ).toBeTruthy(),
  );
});

test("deletes a release and shows the others", async () => {
  const user = await openRelease("Winter");
  await user.click(main().getByRole("button", { name: "Options of Winter" }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
  const dialog = await sheet("Delete Winter?");
  await user.click(dialog.getByRole("button", { name: /^Its issues/ }));
  // Released and archived ones get no more issues.
  const options = await screen.findAllByRole("option", { name: /^(Leave|Move)/ });
  expect(options).toHaveLength(2);
  await user.click(options[1]);
  await user.click(dialog.getByRole("button", { name: "Delete" }));
  await main().findByRole("heading", { name: /Kitchen releases/ });
  expect(rows()).toEqual(["Spring", "Autumn"]);
  expect(backend.requests).toEqual([["delete_release", "Winter", "Spring"]]);
});
