// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { RichText } from "../shared/RichText";
import MarkdownText from "./MarkdownText";
import { fromMarkdown } from "./markdown";

afterEach(cleanup);

const html = (markdown: string) =>
  render(<RichText node={fromMarkdown(markdown)!} />).container.innerHTML;

test("shows the formatting of Markdown", () => {
  expect(html("# Tea\n\nVery **hot *and* green**, `80 &amp;`, ~~cold~~ &amp; fast  \nnow")).toBe(
    "<h2>Tea</h2><p>Very <strong>hot </strong><strong><em>and</em></strong><strong> green</strong>, " +
      "<code>80 &amp;amp;</code>, <s>cold</s> &amp; fast<br>now</p>",
  );
  expect(html("3. Boil\n   - White\n4. Pour\n\n---\n\n> Wait")).toBe(
    '<ol start="3"><li>Boil<ul><li>White</li></ul></li><li>Pour</li></ol><hr>' +
      "<blockquote><p>Wait</p></blockquote>",
  );
  expect(html("```sh\nkettle <on>\n```")).toBe("<pre><code>kettle &lt;on&gt;</code></pre>");
  expect(html("| a | b |\n|---|---|\n| 1 | *2* |")).toContain(
    '<td colspan="1" rowspan="1"><em>2</em></td>',
  );
});

test("shows which tasks are done", () => {
  const { container } = render(<RichText node={fromMarkdown("- [x] Buy\n- [ ] Tell")!} />);
  const boxes = [...container.querySelectorAll("input")];
  expect(boxes.map(({ checked }) => checked)).toEqual([true, false]);
  expect(container.textContent).toBe("BuyTell");
});

test("keeps the facts about the file apart", () => {
  expect(html("---\ntitle: Tea\n---\nHot")).toBe("<pre><code>title: Tea</code></pre><p>Hot</p>");
});

test("runs and loads nothing from the file", () => {
  const { container } = render(
    <RichText
      node={fromMarkdown(
        '<p onclick="a()">A <b>pot</b></p>\n\n<script>alert(1)</script>\n\n' +
          "![pixel](https://tracker.example/a.png) [bad](javascript:alert(1)) a<br>b <img src=x>",
      )!}
    />,
  );
  expect(container.querySelector("img, script, b, [onclick]")).toBeNull();
  expect([...container.querySelectorAll("a")].map(({ href }) => href)).toEqual([
    "https://tracker.example/a.png",
  ]);
  expect(container.textContent).toContain("A pot");
});

test("decodes the address of a link", () => {
  const { container } = render(
    <RichText node={fromMarkdown("[one](https://example.com/?a=1&amp;b=2)")!} />,
  );
  expect(container.querySelector("a")!.href).toBe("https://example.com/?a=1&b=2");
});

test("shows a file with too many levels or cells as it is", () => {
  const files = [
    `${">".repeat(200)}a`,
    `${">".repeat(16_000)}a`,
    `${"*".repeat(500)}a${"*".repeat(500)}`,
    `${"|a".repeat(5000)}|\n${"|-".repeat(5000)}|\n\t\n${"|x|\n".repeat(5000)}`,
  ];
  for (const text of files) {
    const { container } = render(<MarkdownText text={text} />);
    expect(container.innerHTML).toMatch(/^<pre>/);
    expect(container.textContent).toBe(text);
  }
});
