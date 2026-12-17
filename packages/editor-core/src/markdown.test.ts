import type { JSONContent } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import { parseMarkdown, serializeMarkdown } from './markdown.ts';

const ORIGIN = 'https://spolix.example.com';
const ATTACHMENT_ID = '123e4567-e89b-42d3-a456-426614174000';

describe('markdown attachment images', () => {
  it('round-trips attachment images with any origin or a relative URL', () => {
    const source: JSONContent = {
      type: 'doc',
      content: [{ type: 'image', attrs: { attachmentId: ATTACHMENT_ID, alt: 'diagram' } }],
    };
    const exported = serializeMarkdown(source, { origin: ORIGIN });
    expect(exported).toContain(`![diagram](${ORIGIN}/api/v1/attachments/${ATTACHMENT_ID})`);

    for (const href of [
      `${ORIGIN}/api/v1/attachments/${ATTACHMENT_ID}`,
      `https://another-instance.example/api/v1/attachments/${ATTACHMENT_ID}?download=1`,
      `/api/v1/attachments/${ATTACHMENT_ID}`,
    ]) {
      const parsed = parseMarkdown(`![diagram](${href})`);
      expect(parsed.content?.[0]).toMatchObject({
        type: 'image',
        attrs: { attachmentId: ATTACHMENT_ID, alt: 'diagram' },
      });
    }
  });

  it('keeps remote images as plain links', () => {
    const parsed = parseMarkdown('![chart](https://img.example.com/chart.png)');
    const paragraph = parsed.content?.[0];
    expect(paragraph?.type).toBe('paragraph');
    expect(paragraph?.content?.[0]).toMatchObject({
      type: 'text',
      text: 'chart',
      marks: [{ type: 'link', attrs: { href: 'https://img.example.com/chart.png' } }],
    });
  });
});
