// @vitest-environment jsdom
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { RichText, type AdfNode } from "./RichText";

afterEach(() => {
  cleanup();
  clearMocks();
});

function html(...content: AdfNode[]) {
  return render(<RichText node={{ type: "doc", content }} />).container.innerHTML;
}

const text = (text: string, ...marks: AdfNode["marks"] & {}): AdfNode => ({
  type: "text",
  text,
  marks,
});

const link = (href: string) => text("a link", { type: "link", attrs: { href } });

test("renders text styles, headings and lists", () => {
  expect(
    html(
      { type: "heading", attrs: { level: 1 }, content: [text("Steps")] },
      {
        type: "orderedList",
        attrs: { order: 3 },
        content: [
          { type: "listItem", content: [text("Boil", { type: "strong" }, { type: "em" })] },
        ],
      },
    ),
  ).toBe('<h2>Steps</h2><ol start="3"><li><em><strong>Boil</strong></em></li></ol>');
});

test("shows tasks as checkboxes that cannot be changed", () => {
  html({
    type: "taskList",
    content: [
      { type: "taskItem", attrs: { state: "DONE" }, content: [text("Buy tea")] },
      { type: "taskItem", attrs: { state: "TODO" }, content: [text("Drink tea")] },
    ],
  });

  const boxes = screen.getAllByRole<HTMLInputElement>("checkbox", { name: /tea$/ });
  expect(boxes.map((box) => box.checked)).toEqual([true, false]);
  expect(boxes.every((box) => box.disabled)).toBe(true);
});

test("keeps the text of unknown nodes", () => {
  expect(html({ type: "somethingNew", content: [text("Still readable")] })).toBe("Still readable");
});

test("opens web links in the browser", () => {
  const opened: unknown[] = [];
  mockIPC((command, payload) => opened.push([command, payload]));
  html(link("https://example.com/tea"));

  const isAllowedToNavigate = fireEvent.click(screen.getByRole("link"));

  expect(isAllowedToNavigate).toBe(false);
  expect(opened).toMatchObject([
    ["plugin:opener|open_url", { url: "https://example.com/tea" }],
  ]);
});

test("shows dangerous links as plain text", () => {
  expect(html(link("javascript:alert(1)"), link("file:///etc/passwd"))).toBe("a linka link");
});
