// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { colorJson } from "./json";

afterEach(cleanup);

test("colors names, texts, numbers and words, also in a part of a file", () => {
  const text = '{"a \\"b\\"" : [-1.5e3, true, "x: 1"], "cut o';
  const { container } = render(<pre>{colorJson(text)}</pre>);

  expect(container.textContent).toBe(text);
  const parts = [...container.querySelectorAll("span")];
  expect(parts.map((part) => [part.className, part.textContent])).toEqual([
    ["name", '"a \\"b\\""'],
    ["number", "-1.5e3"],
    ["word", "true"],
    ["string", '"x: 1"'],
    ["string", '"cut o'],
  ]);
});
