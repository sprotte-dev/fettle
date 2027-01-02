// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { Edit } from "../backend";
import { SESSION, useBackend } from "../testing";
import { saveEdit, useEdited } from "./saved";

useBackend();

test("tells nobody in another account about an edit, whose issue can have the same ID there", async () => {
  const account = SESSION.account!;
  const [own, other] = [vi.fn(), vi.fn()];
  renderHook(() => useEdited(account, own));
  renderHook(() => useEdited("me other.atlassian.net", other));

  const edit: Edit = { field: "summary", value: "Water the plants" };
  await saveEdit(account, "2", edit);
  expect(own).toHaveBeenCalledExactlyOnceWith("2", edit);
  expect(other).not.toHaveBeenCalled();
});
