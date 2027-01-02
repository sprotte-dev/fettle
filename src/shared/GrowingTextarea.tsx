import { useLayoutEffect, useRef, type ComponentProps, type RefObject } from "react";

interface Props extends ComponentProps<"textarea"> {
  ref?: RefObject<HTMLTextAreaElement | null>;
}

/** WebKit has it since Safari 26.2. Apps on macOS 15 never get that version, even with its Safari. */
const isBuiltIn = () => CSS.supports("field-sizing", "content");

function fit(field: HTMLTextAreaElement) {
  // A scrollbar would make the lines shorter while they are measured.
  field.style.overflow = "hidden";
  field.style.height = "auto";
  const borders = field.offsetHeight - field.clientHeight;
  field.style.height = `${field.scrollHeight + borders}px`;
  field.style.overflow = "";
}

/** As high as its text. The styles do this with `field-sizing` where the system knows it. */
export function GrowingTextarea({ ref, ...props }: Props) {
  const own = useRef<HTMLTextAreaElement>(null);
  const field = ref ?? own;

  useLayoutEffect(() => {
    if (!isBuiltIn()) fit(field.current!);
  }, [field, props.value]);

  useLayoutEffect(() => {
    if (isBuiltIn()) return;
    const element = field.current!;
    let width = element.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      // WebKit reports an error when the observer itself changes the size.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fit(element));
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [field]);

  return <textarea ref={field} rows={1} {...props} />;
}
