import { useState, useSyncExternalStore, type CSSProperties } from "react";
import { pictureUrl, type Person } from "../backend";
import { createListeners } from "./listeners";
import "./Avatar.css";
import { useAccount } from "./saved";

/** The addresses of the pictures that have been on the screen. They are there at once the next time. */
const seen = new Set<string>();
/** Those that could not be loaded. */
const missing = new Set<string>();
const { subscribe, notify } = createListeners();

/** A sync can have found the address of a picture, or the connection is back. */
export function retryPictures() {
  if (missing.size === 0) return;
  missing.clear();
  notify();
}

/**
 * The picture of a person. The initials below it show until it is there, and when there is none.
 * The name is always written next to it, so it means nothing to a screen reader.
 */
export function Avatar({ person }: { person: Person | null }) {
  const account = useAccount();
  // Two accounts can know the same person with another picture.
  const url = person?.id ? pictureUrl(account, person.id) : undefined;
  const isMissing = useSyncExternalStore(subscribe, () => !url || missing.has(url));
  const [loaded, setLoaded] = useState(() => (url && seen.has(url) ? url : undefined));
  if (!person) return <span className="avatar nobody" aria-hidden />;
  return (
    <span
      className={isMissing || loaded !== url ? "avatar" : "avatar loaded"}
      aria-hidden
      data-initials={initials(person.name)}
      style={{ "--hue": hue(person.id || person.name) } as CSSProperties}
    >
      {url && !isMissing && (
        <img
          key={url}
          src={url}
          alt=""
          draggable={false}
          onLoad={() => {
            seen.add(url);
            setLoaded(url);
          }}
          onError={() => {
            seen.delete(url);
            setLoaded(undefined);
            missing.add(url);
            notify();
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
