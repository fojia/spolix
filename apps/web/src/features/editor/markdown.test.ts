import { describe, expect, it } from 'vitest';
import { extractTitle, parseMarkdown, serializeMarkdown, slugify } from './markdown.ts';

const ORIGIN = 'https://spolix.example.com';

function serialize(doc: unknown) {
  return serializeMarkdown(doc as never, {
    origin: ORIGIN,
    resolvePageTitle: (id) => (id === 'page-1' ? 'Architecture' : undefined),
  });
}

describe('markdown export', () => {
  it('serializes headings, lists, task lists, tables, code blocks, links and custom nodes', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Hello ' },
            { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' and ' },
            { type: 'text', text: 'a link', marks: [{ type: 'link', attrs: { href: 'https://x.dev' } }] },
          ],
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }],
            },
          ],
        },
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { checked: true },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'done' }] }],
            },
            {
              type: 'taskItem',
              attrs: { checked: false },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'todo' }] }],
            },
          ],
        },
        {
          type: 'codeBlock',
          attrs: { language: 'ts' },
          content: [{ type: 'text', text: 'const a = 1;' }],
        },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }],
                },
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B' }] }],
                },
              ],
            },
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: '1' }] }],
                },
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: '2' }] }],
                },
              ],
            },
          ],
        },
        {
          type: 'paragraph',
          content: [
            { type: 'mention', attrs: { id: 'u1', label: 'Anna' } },
            { type: 'text', text: ' ' },
            { type: 'pageRef', attrs: { pageId: 'page-1' } },
            { type: 'text', text: ' ' },
            { type: 'pageRef', attrs: { pageId: 'page-unknown' } },
          ],
        },
        { type: 'taskRef', attrs: { issueKey: 'WEB-12' } },
        { type: 'viewEmbed', attrs: { viewId: 'v1' } },
        { type: 'image', attrs: { attachmentId: 'att1', alt: 'diagram' } },
      ],
    };
    const md = serialize(doc);
    expect(md).toContain('# Title');
    expect(md).toContain('**bold**');
    expect(md).toContain('[a link](https://x.dev)');
    expect(md).toMatch(/- one/);
    expect(md).toContain('- [x] done');
    expect(md).toContain('- [ ] todo');
    expect(md).toContain('```ts\nconst a = 1;\n```');
    expect(md).toMatch(/\| A\s+\| B\s+\|/);
    expect(md).toMatch(/\| 1\s+\| 2\s+\|/);
    expect(md).toContain('@Anna');
    expect(md).toContain(`[Architecture](${ORIGIN}/wiki/page-1)`);
    expect(md).toContain(`[page](${ORIGIN}/wiki/page-unknown)`);
    expect(md).toContain(`[WEB-12](${ORIGIN}/issues/WEB-12)`);
    expect(md).toContain(`![diagram](${ORIGIN}/api/v1/attachments/att1)`);
    expect(md).not.toContain('viewEmbed');
  });
});

describe('markdown import', () => {
  it('parses markdown into editor json and extracts the first h1 as title', () => {
    const md = [
      '# My Spec',
      '',
      'Some **bold** text and [a link](https://x.dev).',
      '',
      '- [ ] task one',
      '- [x] task two',
      '',
      '```ts',
      'const a = 1;',
      '```',
    ].join('\n');
    const doc = parseMarkdown(md);
    const { title, content } = extractTitle(doc);
    expect(title).toBe('My Spec');
    const types = JSON.stringify(content);
    expect(types).toContain('taskList');
    expect(types).toContain('taskItem');
    expect(types).toContain('codeBlock');
    expect(types).toContain('"bold"');
    expect(types).toContain('"link"');
    // the heading text must not survive in the body
    expect(types).not.toContain('My Spec');
  });

  it('keeps markdown images as plain links, not image nodes', () => {
    const doc = parseMarkdown('![chart](https://img.example.com/chart.png)');
    const json = JSON.stringify(doc);
    expect(json).not.toContain('"image"');
    expect(json).toContain('https://img.example.com/chart.png');
    expect(json).toContain('"link"');
  });

  it('never produces raw html or script nodes from markdown html', () => {
    const doc = parseMarkdown('text\n\n<script>alert(1)</script>\n\n<div onclick="x">hi</div>');
    const json = JSON.stringify(doc);
    expect(json).not.toContain('"html"');
    expect(json).not.toContain('"type":"script"');
    // raw html survives only as inert escaped text, never as markup that can execute
    for (const node of doc.content ?? []) expect(node.type).toBe('paragraph');
  });

  it('falls back to no title when there is no h1', () => {
    const { title } = extractTitle(parseMarkdown('## Not h1\n\ntext'));
    expect(title).toBeNull();
  });

  it('keeps a mid-document h1 in place instead of extracting it as title', () => {
    const { title, content } = extractTitle(parseMarkdown('Intro paragraph\n\n# Section heading\n\nmore'));
    expect(title).toBeNull();
    const json = JSON.stringify(content);
    expect(json).toContain('Section heading');
    // the heading stays before 'more', i.e. document order is preserved
    expect(json.indexOf('Intro paragraph')).toBeLessThan(json.indexOf('Section heading'));
    expect(json.indexOf('Section heading')).toBeLessThan(json.indexOf('more'));
  });

  it('strips script-protocol links but keeps safe ones', () => {
    const doc = parseMarkdown('[click](javascript:alert(1)) and [ok](https://x.dev) and [rel](/wiki/a)');
    const json = JSON.stringify(doc);
    expect(json).not.toContain('javascript:');
    expect(json).toContain('click');
    expect(json).toContain('https://x.dev');
    expect(json).toContain('/wiki/a');
  });
});

describe('slugify', () => {
  it('makes safe filenames', () => {
    expect(slugify('My Spec v2')).toBe('my-spec-v2');
    expect(slugify('Раздел один')).toBe('раздел-один');
    expect(slugify('!!!')).toBe('page');
  });
});
