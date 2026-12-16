/**
 * Mutable context for markdown serialization of custom nodes.
 * Set by the serializer before converting and reset right after; conversion is
 * synchronous, so a module-level context is safe even on a server handling
 * concurrent requests.
 */
export const markdownContext: {
  origin: string;
  resolvePageTitle: (pageId: string) => string | undefined;
} = {
  origin: '',
  resolvePageTitle: () => undefined,
};
