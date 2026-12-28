// @vitest-environment jsdom
import { beforeEach, expect, test } from "vitest";
import { nextTo } from "./Popover";

const SIZE = { width: 280, height: 360 };

beforeEach(() => {
  window.innerWidth = 1000;
  window.innerHeight = 800;
});

function elementAt(x: number, y: number, width: number, height: number) {
  const element = document.createElement("button");
  element.getBoundingClientRect = () => new DOMRect(x, y, width, height);
  return element;
}

test("opens below an element, or above it when there is more space", () => {
  expect(nextTo(elementAt(100, 50, 60, 20), SIZE)).toEqual({ left: 100, top: 74, maxHeight: 360 });
  expect(nextTo(elementAt(100, 700, 60, 20), SIZE)).toEqual({
    left: 100,
    bottom: 104,
    maxHeight: 360,
  });
});

test("stays in the window at its right edge and for an element that is out of sight", () => {
  expect(nextTo(elementAt(900, 50, 60, 20), SIZE)).toEqual({ right: 40, top: 74, maxHeight: 360 });
  expect(nextTo({ x: 100, y: 5000 }, SIZE)).toEqual({ left: 100, bottom: 12, maxHeight: 360 });
});
