import { lexer, type MarkedToken, type Token, type Tokens } from "marked";
import type { AdfNode } from "../shared/RichText";

type Marks = NonNullable<AdfNode["marks"]>;

/**
 * Turns Markdown into the format of Jira's texts, so that it looks the same and nothing in it can
 * run or load. Of HTML, only the text stays.
 */
export function fromMarkdown(markdown: string): AdfNode {
  // Other programs keep facts about the file there. Markdown would see a heading.
  const facts = /^---\r?\n([^]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  const content = blocks(lexer(markdown.slice(facts?.[0].length)));
  return { type: "doc", content: facts ? [codeBlock(facts[1]), ...content] : content };
}

const blocks = (tokens: Token[]) => tokens.flatMap(block);

function block(token: Token): AdfNode | AdfNode[] {
  // The type of `Token` also allows any other one.
  const known = token as MarkedToken;
  switch (known.type) {
    case "heading":
      return { type: "heading", attrs: { level: known.depth }, content: inline(known.tokens) };
    case "paragraph":
      return { type: "paragraph", content: inline(known.tokens) };
    case "blockquote":
      return { type: "blockquote", content: blocks(known.tokens) };
    case "code":
      return codeBlock(known.text);
    case "hr":
      return { type: "rule" };
    case "list":
      return list(known);
    case "table":
      return table(known);
    case "html": {
      const text = textOf(known.text).trim();
      return text ? { type: "paragraph", content: [{ type: "text", text }] } : [];
    }
    // The content of a list item without empty lines.
    case "text":
      return inline([known]);
    default:
      return [];
  }
}

const codeBlock = (text: string): AdfNode => ({
  type: "codeBlock",
  content: [{ type: "text", text }],
});

function list({ ordered, start, items }: Tokens.List): AdfNode {
  const isTasks = items.some(({ task }) => task);
  return {
    type: isTasks ? "taskList" : ordered ? "orderedList" : "bulletList",
    attrs: ordered ? { order: start } : {},
    content: items.map(({ task, checked, tokens }) => ({
      type: task ? "taskItem" : "listItem",
      attrs: { state: checked ? "DONE" : "TODO" },
      content: blocks(tokens),
    })),
  };
}

function table({ header, rows }: Tokens.Table): AdfNode {
  const row = (type: string, cells: Tokens.TableCell[]): AdfNode => ({
    type: "tableRow",
    content: cells.map(({ tokens }) => ({ type, content: inline(tokens) })),
  });
  return {
    type: "table",
    content: [row("tableHeader", header), ...rows.map((cells) => row("tableCell", cells))],
  };
}

function inline(tokens: Token[], marks: Marks = []): AdfNode[] {
  return tokens.flatMap((token) => {
    const known = token as MarkedToken;
    const text = (text: string, ...more: Marks): AdfNode => ({
      type: "text",
      text,
      marks: [...more, ...marks],
    });
    const within = (tokens: Token[], ...more: Marks) => inline(tokens, [...more, ...marks]);
    switch (known.type) {
      case "text":
        return "tokens" in known && known.tokens
          ? within(known.tokens)
          : text(withCharacters(known.text));
      case "escape":
        return text(known.text);
      case "strong":
        return within(known.tokens, { type: "strong" });
      case "em":
        return within(known.tokens, { type: "em" });
      case "del":
        return within(known.tokens, { type: "strike" });
      case "codespan":
        return text(known.text, { type: "code" });
      case "link":
        return within(known.tokens, { type: "link", attrs: { href: known.href } });
      // Loading it would tell its owner who reads the file.
      case "image":
        return text(known.text || known.href, { type: "link", attrs: { href: known.href } });
      case "br":
        return { type: "hardBreak" };
      case "html":
        return /^<br\b/i.test(known.text) ? { type: "hardBreak" } : [];
      default:
        return [];
    }
  });
}

/** Markdown can contain characters like `&copy;`. A text field knows them, but no elements. */
function withCharacters(text: string) {
  if (!/&#?\w+;/.test(text)) return text;
  const field = document.createElement("textarea");
  field.innerHTML = text;
  return field.value;
}

const textOf = (html: string) =>
  new DOMParser().parseFromString(html, "text/html").body.textContent;
