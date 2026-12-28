// @vitest-environment jsdom
import { act, fireEvent, render } from "@testing-library/react";
import { expect, test } from "vitest";
import { SAM, useBackend } from "../testing";
import { Avatar, initials, retryPictures } from "./Avatar";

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

  fireEvent.error(pictures()[0]!);
  expect(pictures()).toHaveLength(0);
  expect(container.querySelector(".avatar")!.getAttribute("data-initials")).toBe("SP");

  act(retryPictures);
  expect(pictures()).toHaveLength(2);
  fireEvent.load(pictures()[0]!);
  expect(container.querySelectorAll(".loaded")).toHaveLength(1);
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
