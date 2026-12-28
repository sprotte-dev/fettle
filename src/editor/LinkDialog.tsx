import { useState } from "react";
import { isComposing } from "../shared/keys";
import { Popover, type Anchor } from "../shared/Popover";
import { safeUrl } from "./schema";

/** The largest one it can have. */
export const LINK_SIZE = { width: 320, height: 80 };

interface Props {
  anchor: Anchor;
  /** The address of the link that is there already. */
  href: string | undefined;
  /** `null` removes the link. */
  onSave: (href: string | null) => void;
  onClose: () => void;
}

/** Asks for the address of a link. */
export function LinkDialog({ anchor, href = "", onSave, onClose }: Props) {
  const [text, setText] = useState(href);
  const [isWrong, setIsWrong] = useState(false);

  function save() {
    const address = text.trim();
    // Without this, an unchanged address of a kind that Fettle does not open would be refused.
    if (address === href) return onClose();
    const url = address && safeUrl(/^[a-z]+:/i.test(address) ? address : `https://${address}`);
    if (url === null) setIsWrong(true);
    else onSave(url || null);
  }

  return (
    <Popover
      label="Link"
      className="link-dialog"
      anchor={anchor}
      size={LINK_SIZE}
      onClose={onClose}
      onKeyDown={(event) => {
        // The editor around it must not get the keys.
        event.stopPropagation();
        if (event.key !== "Enter" || isComposing(event.nativeEvent)) return;
        event.preventDefault();
        save();
      }}
    >
      <input
        type="text"
        aria-label="Address of the link"
        placeholder={href ? "Empty removes the link" : "Address"}
        spellCheck={false}
        value={text}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setText(event.target.value)}
      />
      {isWrong && <p role="alert">This is not a web address.</p>}
    </Popover>
  );
}
