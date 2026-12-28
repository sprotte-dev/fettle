// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp, useBackend } from "../testing";

useBackend();

test("shows the name and key of a button once the mouse really moves there", async () => {
  await renderApp();
  const search = screen.getByRole("button", { name: "Search" });
  const filter = screen.getByRole("button", { name: "Filter" });

  fireEvent.pointerMove(search, { screenX: 10, screenY: 10 });
  expect((await screen.findByRole("tooltip")).textContent).toBe("Search ⌘K");

  // Scrolling moves something else under the mouse, which stays where it is.
  fireEvent.scroll(screen.getByRole("listbox"));
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  fireEvent.pointerMove(filter, { screenX: 10, screenY: 10 });
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.pointerMove(filter, { screenX: 11, screenY: 10 });
  expect((await screen.findByRole("tooltip")).textContent).toBe("Filter F");
});
