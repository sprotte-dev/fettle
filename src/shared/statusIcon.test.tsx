// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import type { StatusCategory } from "../backend";
import { StatusIcon } from "./StatusIcon";

test.each<[string, StatusCategory, string]>([
  ["Backlog", "inProgress", "backlog"],
  ["Product backlog", "toDo", "backlog"],
  ["Produktbacklog", "inProgress", "backlog"],
  ["Removed from backlog", "done", "done"],
  ["In Progress", "inProgress", "inProgress"],
])("%s in the category %s looks like %s", (name, category, shape) => {
  render(<StatusIcon status={{ name, category }} isNamed />);
  const icon = screen.getByRole("img", { name });
  expect(icon.classList).toContain(shape);
  expect(icon.querySelector("[stroke-dasharray]") !== null).toBe(shape === "backlog");
  expect(icon.querySelector(".check") !== null).toBe(shape === "done");
});
