import { Marked, type MarkedToken, type Token, type Tokens } from "marked";
import type { AdfNode } from "../shared/RichText";

type Marks = NonNullable<AdfNode["marks"]>;

/** Nobody writes more levels, and too many crash the window. */
const DEEPEST = 100;
/** The parser fills short rows up, so a small file can have millions. */
const MOST_CELLS = 50_000;

/**
 * Turns Markdown into the format of Jira's texts, so that it looks the same and nothing in it can
 * run or load. Of HTML, only the text stays. `undefined` when it has too many levels or cells.
 */
export function fromMarkdown(markdown: string): AdfNode | undefined {
  try {
    return convert(markdown);
  } catch (error) {
    // The parser itself also fails like this.
    if (error instanceof RangeError) return;
    throw error;
  }
}

function convert(markdown: string): AdfNode {
  // Other programs keep facts about the file there. Markdown would see a heading.
  const facts = /^---\r?\n([^]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  const content = blocks(parse(markdown.slice(facts?.[0].length)));
  return { type: "doc", content: facts ? [codeBlock(facts[1]), ...content] : content };
}

function parse(markdown: string) {
  let cells = 0;
  const parser = new Marked({
    tokenizer: {
      table(text) {
        const [names, line = ""] = text.split("\n", 2);
        if (/^[\s|:-]+$/.test(line) && /[|:]/.test(line)) {
          const [table] = text.split(/\n[ \t]*\n/, 1);
          cells += names.split("|").length * table.split("\n").length;
          if (cells > MOST_CELLS) throw new RangeError("Too many cells");
        }
        // The parser itself does the rest.
        return false;
      },
    },
  });
  return parser.lexer(markdown);
}

function blocks(tokens: Token[], depth = 0) {
  if (depth > DEEPEST) throw new RangeError("Too many levels");
  return tokens.flatMap((token) => block(token, depth));
}

function block(token: Token, depth: number): AdfNode | AdfNode[] {
  // The type of `Token` also allows any other one.
  const known = token as MarkedToken;
  switch (known.type) {
    case "heading":
      return { type: "heading", attrs: { level: known.depth }, content: inline(known.tokens) };
    case "paragraph":
      return { type: "paragraph", content: inline(known.tokens) };
    case "blockquote":
      return { type: "blockquote", content: blocks(known.tokens, depth + 1) };
    case "code":
      return codeBlock(known.text);
    case "hr":
      return { type: "rule" };
    case "list":
      return list(known, depth);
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

function list({ ordered, start, items }: Tokens.List, depth: number): AdfNode {
  const isTasks = items.some(({ task }) => task);
  return {
    type: isTasks ? "taskList" : ordered ? "orderedList" : "bulletList",
    attrs: ordered ? { order: start } : {},
    content: items.map(({ task, checked, tokens }) => ({
      type: task ? "taskItem" : "listItem",
      attrs: { state: checked ? "DONE" : "TODO" },
      content: blocks(tokens, depth + 1),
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
  if (marks.length > DEEPEST) throw new RangeError("Too many levels");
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
        return within(known.tokens, linkTo(known.href));
      // Loading it would tell its owner who reads the file.
      case "image":
        return text(withCharacters(known.text || known.href), linkTo(known.href));
      case "br":
        return { type: "hardBreak" };
      case "html":
        return /^<br\b/i.test(known.text) ? { type: "hardBreak" } : [];
      default:
        return [];
    }
  });
}

const linkTo = (href: string) => ({ type: "link", attrs: { href: withCharacters(href) } });

/** Markdown can contain characters like `&copy;`. A text field knows them, but no elements. */
function withCharacters(text: string) {
  if (!/&#?\w+;/.test(text)) return text;
  const field = document.createElement("textarea");
  field.innerHTML = text;
  return field.value;
}

const textOf = (html: string) =>
  new DOMParser().parseFromString(html, "text/html").body.textContent;
