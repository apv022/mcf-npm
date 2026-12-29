export function escape(value: unknown): string {
  return String(value ?? '').replace(
    /[&<>'"]/g,
    (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[x]!,
  );
}
/** One paragraph without its wrapper, for use inside a label or a heading. */
export function inline(html: string): string {
  const match = /^\s*<p>([\s\S]*)<\/p>\s*$/.exec(html);
  return match && !match[1].includes('<p>') ? match[1] : html;
}
