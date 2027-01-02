// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { NO_FILTER } from "../shared/filter";
import { backend, finishSync, pause, renderApp, selected, SYNCED, useBackend } from "../testing";

useBackend();

const field = () => screen.getByLabelText<HTMLTextAreaElement>("JQL query");
const rows = () => screen.queryAllByRole("option").map(({ textContent }) => textContent);
const DONE = "statusCategory = Done ORDER BY resolved";

const savedQuery = (jql = DONE) => ({
  id: 1,
  name: "Finished",
  view: {
    list: { kind: "query" as const, id: jql },
    filter: NO_FILTER,
    arrangement: { sort: "jira" as const, group: "none" as const },
    names: {},
  },
});

test("shows what a query finds like any other list, in its own order", async () => {
  backend.lists[`query:${DONE}`] = ["4", "1", "2"];
  const user = await renderApp();
  await user.keyboard("q");
  await screen.findByText(/Type a query above/);
  await user.keyboard(`${DONE}{Enter}`);

  await waitFor(() => expect(rows()).toHaveLength(3));
  expect(rows()[0]).toContain("DEMO-4");
  expect(backend.visible).toEqual([`query:${DONE}`]);
  expect(field().value).toBe(DONE);
  await user.keyboard("j");
  expect(selected()).toContain("DEMO-1");

  await user.keyboard("fkettle");
  await waitFor(() => expect(rows()).toHaveLength(1));
  await user.keyboard("{Escape}{Escape}v");
  await user.click(await screen.findByRole("option", { name: "Key" }));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(rows()[0]).toContain("DEMO-1"));
});

test("keeps the last issues while Jira refuses a query, and says why", async () => {
  backend.lists[`query:${DONE}`] = ["1", "2"];
  backend.savedFilters = [savedQuery()];
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Finished" }));
  await waitFor(() => expect(rows()).toHaveLength(2));

  const answer = pause();
  backend.onCheckQuery = async () => {
    await answer.promise;
    throw "Field 'colour' does not exist.";
  };
  await user.keyboard("qcolour = red{Enter}");
  screen.getByText("Asking Jira");
  await answer.resume();
  expect(screen.getByRole("alert").textContent).toBe("Field 'colour' does not exist.");
  expect(field().value).toBe("colour = red");
  expect(rows()).toHaveLength(2);
  // It would save a query that the user does not see.
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

  backend.onCheckQuery = () => undefined;
  await user.clear(field());
  await user.type(field(), `${DONE}{Enter}`);
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

test("only counts the last answer, also when the user has undone a change", async () => {
  const answers = [pause(), pause()];
  let asked = 0;
  backend.onCheckQuery = async () => {
    const index = asked++;
    await answers[index].promise;
    if (index === 0) throw "Too slow.";
  };
  const user = await renderApp();
  await user.keyboard("qproject = TEA{Enter} {Backspace}{Enter}");
  await answers[0].resume();
  expect(screen.queryByRole("alert")).toBeNull();
  screen.getByText("Asking Jira");

  await user.keyboard(" AND");
  await answers[1].resume();
  expect(field().value).toBe("project = TEA AND");
  screen.getByText(/Type a query above/);
});

test("a slow answer does not get in the way of what the user does next", async () => {
  backend.lists[`query:${DONE}`] = ["1", "2"];
  backend.savedFilters = [savedQuery()];
  const user = await renderApp();
  const list = pause();
  backend.onReadList = () => list.promise;
  await user.click(await screen.findByRole("button", { name: "Finished" }));
  await user.clear(field());
  await user.type(field(), "type = Bug");
  await list.resume();
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(document.activeElement).toBe(field());

  const answer = pause();
  backend.onCheckQuery = () => answer.promise;
  await user.keyboard("{Enter}");
  await user.click(screen.getAllByRole("option")[0]);
  await screen.findByRole("article", { name: "DEMO-1" });
  await answer.resume();
  screen.getByRole("article", { name: "DEMO-1" });
  expect(rows()).toHaveLength(2);
});

test("saves a query under a name and updates it with another one", async () => {
  backend.lists[`query:${DONE}`] = ["1"];
  backend.lists["query:type = Bug"] = ["2", "3"];
  const user = await renderApp();
  await user.keyboard(`q${DONE}{Enter}`);
  await user.click(await screen.findByRole("button", { name: "Save" }));
  await user.type(await screen.findByLabelText("Name"), "Finished{Enter}");
  await screen.findByRole("heading", { name: "Finished" });
  expect(backend.savedFilters).toEqual([savedQuery()]);
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

  await user.keyboard("qtype = Bug{Enter}");
  await waitFor(() => expect(rows()).toHaveLength(2));
  screen.getByRole("heading", { name: "Finished" });
  await user.keyboard("{Meta>}s{/Meta}");
  await screen.findByText("This replaces the saved filter.");
  await user.click(screen.getByRole("button", { name: "Update" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(backend.savedFilters).toEqual([savedQuery("type = Bug")]);

  // Its name does not belong to the first query any more.
  await user.keyboard("{Meta>}{ArrowLeft}{/Meta}");
  await waitFor(() => expect(field().value).toBe(DONE));
  screen.getByRole("heading", { name: "JQL search" });

  // No step back seems to do nothing.
  await user.keyboard("{Meta>}{ArrowLeft}{/Meta}");
  expect(field().value).toBe("");

  // A new one starts without the saved one.
  const sidebar = within(screen.getByRole("navigation", { name: "Lists" }));
  await user.click(sidebar.getByRole("button", { name: "Search with JQL" }));
  expect(field().value).toBe("");
  screen.getByRole("heading", { name: "JQL search" });
  // There is nothing to save yet, whatever the filter says.
  screen.getByRole("button", { name: "Filter" }).click();
  await user.type(await screen.findByLabelText("Filter by text"), "kettle{Meta>}s{/Meta}");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("says when a query finds more than Fettle loads, or cannot load again", async () => {
  backend.lists[`query:${DONE}`] = ["1", "2"];
  backend.states[`query:${DONE}`] = { ...SYNCED, isShortened: true };
  backend.savedFilters = [savedQuery()];
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Finished" }));
  await screen.findByText("Only the first 2 issues");

  backend.states[`query:${DONE}`] = { ...SYNCED, error: "The project is gone." };
  await finishSync({ changed: { lists: [{ kind: "query", id: DONE }] } });
  expect((await screen.findByRole("alert")).textContent).toBe("The project is gone.");
  expect(rows()).toHaveLength(2);
});

test("a pasted link to a search in Jira opens it, from the search and from its page", async () => {
  const link = (jql: string, page = "issues/") =>
    `https://example.atlassian.net/${page}?jql=${encodeURIComponent(jql)}`;
  backend.lists["query:parent = DEMO-2"] = ["3"];
  backend.lists["query:type = Bug"] = ["2", "4"];
  const user = await renderApp();
  await user.keyboard("{Meta>}k{/Meta}");
  const search = screen.getByRole("combobox");
  await user.click(search);
  await user.paste(link("parent = DEMO-2", "browse/DEMO-3/"));
  await screen.findByRole("option", { name: "Open DEMO-3", selected: true });
  await user.clear(search);
  await user.paste(`${link("parent = DEMO-2")}&selectedIssue=DEMO-3`);
  await screen.findByRole("option", { name: "Search with JQL: parent = DEMO-2", selected: true });
  backend.onCheckQuery = () => Promise.reject("The issue does not exist.");
  await user.keyboard("{Enter}");
  expect((await screen.findByRole("alert")).textContent).toBe("The issue does not exist.");
  screen.getByRole("heading", { name: "My issues" });
  backend.onCheckQuery = () => undefined;
  await user.keyboard("{Enter}");
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(field().value).toBe("parent = DEMO-2");

  await user.keyboard("q");
  await user.paste(link("type = Bug"));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(field().value).toBe("type = Bug");

  // The same one again starts afresh.
  await user.keyboard("q{End} AND{Meta>}k{/Meta}");
  await user.click(screen.getByRole("combobox"));
  await user.paste(link("type = Bug"));
  await screen.findByRole("option", { name: "Search with JQL: type = Bug", selected: true });
  await user.keyboard("{Enter}");
  await waitFor(() => expect(field().value).toBe("type = Bug"));
});

test("runs no query from a link to another site", async () => {
  const asked: string[] = [];
  backend.onCheckQuery = (jql) => void asked.push(jql);
  const user = await renderApp();
  await user.keyboard("q");
  await screen.findByText(/Type a query above/);
  const run = async (text: string) => {
    await user.clear(field());
    await user.paste(text);
    await user.keyboard("{Enter}");
  };
  const path = `issues/?jql=${encodeURIComponent(DONE)}`;

  for (const link of [path, "issues/?filter=10001", "browse/DEMO-2"]) {
    backend.opened = [];
    await run(`https://pot.atlassian.net/${link}`);
    await screen.findByText("This link leads to another Jira site, pot.atlassian.net.");
    await user.click(screen.getByRole("button", { name: "Open link in browser" }));
    expect(backend.opened).toEqual([`https://pot.atlassian.net/${link}`]);
  }
  await run(
    "https://example.atlassian.net/issues/?filter=10001 https://pot.atlassian.net/browse/DEMO-2",
  );
  await screen.findByText("This link leads to another Jira site, pot.atlassian.net.");
  await user.type(field(), "3");
  expect(screen.queryByRole("button", { name: "Open link in browser" })).toBeNull();
  expect(asked).toEqual([]);

  const mention = 'text ~ "https://pot.atlassian.net/browse/DEMO-2"';
  await run(mention);
  await run(`https://example.atlassian.net/${path}`);
  await run("https://example.atlassian.net/issues/?filter=10001");
  await run(`https://example.atlassian.net.example.com/${path}`);
  await waitFor(() => expect(asked).toEqual([mention, DONE, "filter = 10001", DONE]));
  expect(screen.queryByText(/another Jira site/)).toBeNull();
});
