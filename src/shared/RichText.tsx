import { Fragment, type ReactNode } from "react";
import { emojiText } from "./emojis";
import { useLinks } from "./issueLinks";
import { isForTab } from "./keys";
import { Media } from "./Media";
import { safeUrl } from "./urls";
import "./RichText.css";

/** A node of the Atlassian Document Format, which Jira uses for all rich text. */
export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: AdfNode[];
  /** Only at the top. */
  version?: number;
}

export function RichText({ node }: { node: AdfNode }) {
  const children = node.content?.map((child, index) => <RichText key={index} node={child} />);
  const attr = (name: string) => attribute(node.attrs, name);

  switch (node.type) {
    case "text":
      return withMarks(node);
    case "paragraph":
      return <p>{children}</p>;
    case "heading": {
      // The issue title is the only first-level heading on the page.
      const level = Math.min(Number(attr("level") ?? 1) + 1, 6);
      const Heading = `h${level}` as "h2";
      return <Heading>{children}</Heading>;
    }
    case "bulletList":
      return <ul>{children}</ul>;
    case "orderedList":
      return <ol start={Number(attr("order") ?? 1)}>{children}</ol>;
    case "listItem":
    case "decisionItem":
      return <li>{children}</li>;
    case "taskList":
    case "decisionList":
      return <ul className="tasks">{children}</ul>;
    case "taskItem":
      return (
        <li>
          <label>
            <input type="checkbox" checked={attr("state") === "DONE"} disabled />
            <span>{children}</span>
          </label>
        </li>
      );
    case "codeBlock":
      return (
        <pre>
          <code>{children}</code>
        </pre>
      );
    case "blockquote":
      return <blockquote>{children}</blockquote>;
    case "panel":
      return <aside className="panel">{children}</aside>;
    case "expand":
    case "nestedExpand":
      return (
        <details>
          <summary>{attr("title") || "Details"}</summary>
          {children}
        </details>
      );
    case "rule":
      return <hr />;
    case "hardBreak":
      return <br />;
    case "table":
      return (
        <div className="table">
          <table>
            <tbody>{children}</tbody>
          </table>
        </div>
      );
    case "tableRow":
      return <tr>{children}</tr>;
    case "tableHeader":
      return <th {...cellSpan(node)}>{children}</th>;
    case "tableCell":
      return <td {...cellSpan(node)}>{children}</td>;
    case "mention":
      return <span className="mention">{attr("text") ?? "@unknown"}</span>;
    case "emoji": {
      const text = emojiText(node.attrs ?? {});
      // Plain text has to name the color of a star, here it is visible.
      const isStar = text.endsWith(" ★");
      return (
        <span
          className="emoji"
          data-name={attr("shortName")}
          title={isStar ? text : undefined}
        >
          {isStar ? "★" : text}
        </span>
      );
    }
    case "status":
      return <span className="lozenge">{attr("text")}</span>;
    case "date":
      return new Date(Number(attr("timestamp"))).toLocaleDateString("en-GB", {
        dateStyle: "medium",
        timeZone: "UTC",
      });
    case "inlineCard": {
      const url = attr("url");
      return url ? <ExternalLink url={url}>{url}</ExternalLink> : null;
    }
    case "blockCard":
    case "embedCard":
      return (
        <p>
          <RichText node={{ ...node, type: "inlineCard" }} />
        </p>
      );
    case "mediaSingle":
      return <figure>{children}</figure>;
    case "mediaGroup":
      return <div className="media-group">{children}</div>;
    case "caption":
      return <figcaption>{children}</figcaption>;
    case "media":
    case "mediaInline": {
      const url = attr("url");
      // An image on another website would tell its owner who reads the issue.
      if (url) return <ExternalLink url={url}>{attr("alt") || url}</ExternalLink>;
      return <Media node={node} />;
    }
    default:
      // Containers such as "doc" and "layoutSection", and anything Jira adds later.
      return children ? <>{children}</> : <Fragment>{attr("text")}</Fragment>;
  }
}

function withMarks({ text, marks = [] }: AdfNode): ReactNode {
  return marks.reduce<ReactNode>((content, { type, attrs }) => {
    switch (type) {
      case "strong":
        return <strong>{content}</strong>;
      case "em":
        return <em>{content}</em>;
      case "underline":
        return <u>{content}</u>;
      case "strike":
        return <s>{content}</s>;
      case "code":
        return <code>{content}</code>;
      case "subsup":
        return attrs?.type === "sub" ? <sub>{content}</sub> : <sup>{content}</sup>;
      case "link":
        return <ExternalLink url={attribute(attrs, "href") ?? ""}>{content}</ExternalLink>;
      default:
        return content;
    }
  }, text);
}

/** An app can put anything into a document, and not every object can become text. */
function attribute(attrs: AdfNode["attrs"], name: string) {
  const value = attrs?.[name];
  return value === undefined || typeof value === "object" ? undefined : String(value);
}

/**
 * Opens in the browser, or in Fettle if it leads to an issue. Other people write this text, so only
 * harmless kinds of links work.
 */
export function ExternalLink({ url, children }: { url: string; children: ReactNode }) {
  const links = useLinks();
  // The opener plugin insists on a lowercase scheme.
  const target = safeUrl(url);
  if (!target) return children;
  const showMenu = links.menuFor(target);
  return (
    <a
      href={target}
      title={url}
      onClick={(event) => {
        event.preventDefault();
        // A click on the text around it starts editing.
        event.stopPropagation();
        links.open(target, isForTab(event));
      }}
      onContextMenu={
        showMenu &&
        ((event) => {
          event.preventDefault();
          showMenu({ x: event.clientX, y: event.clientY });
        })
      }
    >
      {children}
    </a>
  );
}

function cellSpan({ attrs }: AdfNode) {
  return {
    colSpan: Number(attribute(attrs, "colspan") ?? 1),
    rowSpan: Number(attribute(attrs, "rowspan") ?? 1),
  };
}
