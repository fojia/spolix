/**
 * Mutable context for markdown serialization of custom nodes.
 * Set by the export caller before serializing; renderMarkdown hooks read it.
 */
export const markdownContext: {
  origin: string;
  resolvePageTitle: (pageId: string) => string | undefined;
} = {
  origin: '',
  resolvePageTitle: () => undefined,
};
