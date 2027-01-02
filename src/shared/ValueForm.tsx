import { useState, type FormEvent, type KeyboardEvent } from "react";
import { GrowingTextarea } from "./GrowingTextarea";
import { isComposing } from "./keys";
import { Popover, type Anchor } from "./Popover";
import "./ValueForm.css";

interface Input {
  /** Missing when it is clear what the user enters. */
  name?: string;
  value: string;
  placeholder?: string;
  isMultiline?: boolean;
}

interface Props {
  label: string;
  anchor?: Anchor;
  inputs: Input[];
  /** Why the last value could not be saved. */
  error?: string;
  onChange: () => void;
  /** Closing the form afterwards is up to the owner. */
  onSave: (values: string[]) => void;
  onClose: () => void;
}

/** Text fields next to the value that they change. */
export function ValueForm({ label, anchor, inputs, error, onChange, onSave, onClose }: Props) {
  const [values, setValues] = useState(() => inputs.map(({ value }) => value));

  function save(event: FormEvent | KeyboardEvent) {
    event.preventDefault();
    onSave(values.map((value) => value.trim()));
  }

  return (
    <Popover
      label={label}
      className="palette value-form"
      anchor={anchor}
      size={{ width: 280, height: 200 }}
      isForm
      onClose={onClose}
    >
      <form onSubmit={save}>
        {inputs.map(({ name, placeholder = "", isMultiline }, index) => {
          const props = {
            "aria-label": name ?? label,
            placeholder,
            spellCheck: false,
            value: values[index],
            onFocus: (event: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) =>
              event.currentTarget.select(),
            onChange: ({ target }: { target: { value: string } }) => {
              setValues(values.map((value, other) => (other === index ? target.value : value)));
              onChange();
            },
          };
          return (
            <label key={index}>
              {name !== undefined && <span className="muted">{name}</span>}
              {isMultiline ? (
                <GrowingTextarea
                  {...props}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.shiftKey) return;
                    if (!isComposing(event.nativeEvent)) save(event);
                  }}
                />
              ) : (
                <input type="text" {...props} />
              )}
            </label>
          );
        })}
        {error !== undefined && <p role="alert">{error}</p>}
        <footer>
          <button type="submit">
            Save <kbd>↵</kbd>
          </button>
          <button type="button" onClick={onClose}>
            Cancel <kbd>Esc</kbd>
          </button>
        </footer>
      </form>
    </Popover>
  );
}
