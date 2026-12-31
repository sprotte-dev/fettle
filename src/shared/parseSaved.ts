/**
 * Reads an object or a list that Fettle has saved as JSON. Nothing when it is damaged or has the form of another version,
 * so that the default applies. An error here would return after every restart.
 */
export function parseSaved<T>(saved: string | null, isValid: (value: T) => boolean) {
  if (!saved) return;
  try {
    const value: T = JSON.parse(saved);
    // It can be anything, so `isValid` can throw as well.
    return value && typeof value === "object" && isValid(value) ? value : undefined;
  } catch {
    return;
  }
}

export const isText = (value: unknown) => typeof value === "string";
export const isTexts = (value: unknown) => Array.isArray(value) && value.every(isText);
