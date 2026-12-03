export const PREVIEW_LENGTH = 160;

export function oneLine(value) {
  return String(value)
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function preview(value, length = PREVIEW_LENGTH) {
  return oneLine(value.slice(0, length));
}
