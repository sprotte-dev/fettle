// @vitest-environment jsdom
import { act, fireEvent, render } from "@testing-library/react";
import { expect, test } from "vitest";
import { SAM, useBackend } from "../testing";
import { Avatar, initials, retryPictures } from "./Avatar";
import { Memory, MemoryContext } from "./saved";

useBackend();

test("shows the initials while there is no picture, and tries again after a sync", () => {
  const { container } = render(
    <>
      <Avatar person={SAM} />
      <Avatar person={SAM} />
    </>,
  );
  const pictures = () => container.querySelectorAll("img");
  expect(pictures()).toHaveLength(2);

  fireEvent.error(pictures()[0]);
  expect(pictures()).toHaveLength(0);
  expect(container.querySelector(".avatar")!.getAttribute("data-initials")).toBe("SP");

  act(retryPictures);
  expect(pictures()).toHaveLength(2);
  fireEvent.load(pictures()[0]);
  expect(container.querySelectorAll(".loaded")).toHaveLength(1);
});

test("keeps the pictures of two accounts apart, even of the same person", () => {
  const avatar = (account: string) => {
    const { container } = render(
      <MemoryContext value={new Memory(account)}>
        <Avatar person={SAM} />
      </MemoryContext>,
    );
    return container;
  };
  const picture = (container: HTMLElement) => container.querySelector("img")!;
  const first = avatar("sam tea.atlassian.net");
  expect(picture(first).src).toContain("account=sam+tea.atlassian.net&person=");
  fireEvent.load(picture(first));
  expect(avatar("sam tea.atlassian.net").querySelector(".loaded")).not.toBeNull();

  const other = avatar("sam coffee.atlassian.net");
  expect(other.querySelector(".loaded")).toBeNull();
  fireEvent.error(picture(other));
  expect(picture(other)).toBeNull();
  expect(picture(first)).not.toBeNull();
});

test("asks for no picture without a person or an ID", () => {
  const { container } = render(
    <>
      <Avatar person={null} />
      <Avatar person={{ id: "", name: "Sam Potter" }} />
    </>,
  );
  expect(container.querySelector("img")).toBeNull();
});

test("takes the first letters of the first and the last name", () => {
  expect(initials("Sam Potter")).toBe("SP");
  expect(initials("anna-maria de la cruz (External)")).toBe("AE");
  expect(initials("élodie")).toBe("É");
  expect(initials("李 小龙")).toBe("李小");
  expect(initials("...")).toBe("");
});
