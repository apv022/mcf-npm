import { marked, type Token } from 'marked';

export interface MarkdownReference {
  kind: 'link' | 'image';
  href: string;
}

/**
 * Extract CommonMark links and images from Marked's token tree. This keeps
 * validation, copying, and rendering aligned for inline and reference forms.
 */
export function markdownReferences(source: string): MarkdownReference[] {
  const references: MarkdownReference[] = [];
  const tokens = marked.lexer(source, { async: false });
  marked.walkTokens(tokens, (token: Token) => {
    if (token.type === 'link' || token.type === 'image')
      references.push({ kind: token.type, href: token.href });
  });
  return references;
}

export function isRemoteReference(reference: string): boolean {
  return /^(?:https?:|mailto:|#|youtube:)/i.test(reference);
}
