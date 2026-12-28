import { useState, useSyncExternalStore, type CSSProperties } from "react";
import { pictureUrl, type Person } from "../backend";
import "./Avatar.css";

/** The people whose picture has been on the screen. It is there at once the next time. */
const seen = new Set<string>();
/** The people whose picture could not be loaded. */
const missing = new Set<string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function tell() {
  for (const listener of listeners) listener();
}

/** A sync can have found the address of a picture, or the connection is back. */
export function retryPictures() {
  if (missing.size === 0) return;
  missing.clear();
  tell();
}

/**
 * The picture of a person. The initials below it show until it is there, and when there is none.
 * The name is always written next to it, so it means nothing to a screen reader.
 */
export function Avatar({ person }: { person: Person | null }) {
  const id = person?.id;
  const isMissing = useSyncExternalStore(subscribe, () => !id || missing.has(id));
  const [loaded, setLoaded] = useState(() => (id && seen.has(id) ? id : undefined));
  if (!person) return <span className="avatar nobody" aria-hidden />;
  return (
    <span
      className={isMissing || loaded !== id ? "avatar" : "avatar loaded"}
      aria-hidden
      data-initials={initials(person.name)}
      style={{ "--hue": hue(person.id || person.name) } as CSSProperties}
    >
      {!isMissing && (
        <img
          key={person.id}
          src={pictureUrl(person.id)}
          alt=""
          draggable={false}
          onLoad={() => {
            seen.add(person.id);
            setLoaded(person.id);
          }}
          onError={() => {
            seen.delete(person.id);
            setLoaded(undefined);
            missing.add(person.id);
            tell();
          }}
        />
      )}
    </span>
  );
}

/** The picture and the name of a person. */
export function PersonName({ person, none }: { person: Person | null; none?: string }) {
  return (
    <span className="person">
      <Avatar person={person} />
      <span>{person?.name ?? none}</span>
    </span>
  );
}

export function initials(name: string) {
  const letters = name.match(/(?<![\p{L}\p{M}\p{N}])[\p{L}\p{N}]/gu) ?? [];
  return [...letters.slice(0, 1), ...letters.slice(1).slice(-1)].join("").toUpperCase();
}

/** The same person always has the same color. */
function hue(id: string) {
  let sum = 0;
  for (const letter of id) sum = (sum * 31 + letter.codePointAt(0)!) % 3600;
  return (sum % 12) * 30;
}
