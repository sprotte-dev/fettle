import type { HistoryEntry, HistoryItem, HistoryValue } from "../backend";
import { PersonName } from "../shared/Avatar";
import { fullDate } from "../shared/dates";
import { historyName, historyText, PEOPLE } from "./historyText";

/** More does not fit into a line. */
const LONGEST = 120;
const isLong = (text: string) => text.length > LONGEST || text.includes("\n");

/** What someone has changed at once. Nothing means that they have created the issue. */
export function Change({ entry: { author, created, items } }: { entry: HistoryEntry }) {
  return (
    <div className="change">
      <p>
        <strong>
          <PersonName person={author} none="Unknown" />
        </strong>{" "}
        {items.length === 0 && "created the issue "}
        <span className="muted">{fullDate(created)}</span>
      </p>
      {items.length > 0 && (
        <ul>
          {items.map((item, index) => (
            <li key={index}>
              <ChangedItem item={item} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ChangedItem({ item: { field, from, to } }: { item: HistoryItem }) {
  const name = historyName(field);
  // Jira does not always say more.
  if (!from && !to) return <span className="muted">{name} changed</span>;
  if ([from, to].some((value) => value && isLong(value.text))) {
    return (
      <details>
        <summary className="muted">
          {name} {from ? (to ? "changed" : "removed") : "added"}
        </summary>
        {from && <LongText name="Before" value={from} />}
        {to && <LongText name="After" value={to} />}
      </details>
    );
  }
  return (
    <>
      <span className="muted">{name}:</span> <Value field={field} value={from} /> →{" "}
      <Value field={field} value={to} />
    </>
  );
}

function LongText({ name, value }: { name: string; value: HistoryValue }) {
  return (
    <>
      <p className="muted">{name}</p>
      <p className="plain-text">{value.text}</p>
    </>
  );
}

function Value({ field, value }: { field: string; value: HistoryValue | null }) {
  if (!value) return <span className="muted">None</span>;
  if (value.id && PEOPLE.includes(field)) {
    return <PersonName person={{ id: value.id, name: value.text }} />;
  }
  return historyText(field, value);
}
