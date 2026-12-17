/**
 * Escapes user-controlled text interpolated into generated Markdown.
 * Newlines are flattened (they would forge structural sections like fake headings)
 * and `[`/`]`/`\` are escaped so the text cannot break out of `[text](href)` links.
 */
export function markdownInlineText(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/([[\]])/g, '\\$1')
    .trim();
}
