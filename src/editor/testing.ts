import type { AdfNode } from "../shared/RichText";

export const text = (text: string, ...marks: string[]): AdfNode => ({
  type: "text",
  text,
  ...(marks.length > 0 && { marks: marks.map((type) => ({ type })) }),
});
export const doc = (...content: AdfNode[]): AdfNode => ({ type: "doc", version: 1, content });
