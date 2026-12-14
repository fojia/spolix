import { attachmentListSchema, canProject, parseIssueKey } from '@app/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { Transform } from 'node:stream';
import { z } from 'zod';
import { attachments, issues, pages, projects, type AttachmentRow } from '../db/schema.ts';
import { requireAuth } from '../lib/auth.ts';
import { AppError } from '../lib/errors.ts';
import { findIssue } from '../lib/issues.ts';
import { assertProjectWritable, loadProjectAccess, requireProject } from '../lib/project-access.ts';

const issueParams = z.object({ issueKey: z.string().min(3).max(25) });
const pageParams = z.object({ pageId: z.uuid() });
const idParams = z.object({ id: z.uuid() });
const issueUploadQuery = z.object({ inline: z.enum(['true', 'false']).optional() });
const INLINE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

function toDto(row: AttachmentRow) {
  return {
    id: row.id,
    issueId: row.issueId,
    pageId: row.pageId,
    inline: row.inline,
    uploaderId: row.uploaderId,
    filename: row.filename,
    contentType: row.contentType,
    size: row.size,
    url: `/api/v1/attachments/${row.id}`,
    createdAt: row.createdAt.toISOString(),
  };
}

async function loadAttachment(app: FastifyInstance, id: string) {
  const [row] = await app.db
    .select({ attachment: attachments, project: projects })
    .from(attachments)
    .leftJoin(issues, eq(issues.id, attachments.issueId))
    .leftJoin(pages, eq(pages.id, attachments.pageId))
    .innerJoin(projects, sql`${projects.id} = coalesce(${issues.projectId}, ${pages.projectId})`)
    .where(eq(attachments.id, id))
    .limit(1);
  if (!row) throw new AppError('NOT_FOUND');
  return row;
}

/**
 * Content types that cannot execute active content when rendered inline in the
 * browser. Notably absent: text/html, image/svg+xml and every XML type — those
 * run attacker script in the app origin, so they are forced into downloads.
 */
const INLINE_SAFE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-icon',
  'text/plain',
  'application/pdf',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'video/mp4',
  'video/webm',
]);

/** Client-supplied media types are untrusted: keep only well-formed `type/subtype` (plus charset), lowercase. */
export function sanitizeContentType(raw: string | undefined): string {
  const value = (raw ?? '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&.+^_-]{0,63}\/[a-z0-9][a-z0-9!#$&.+^_-]{0,63}(;\s?charset=[a-z0-9._-]{1,32})?$/.test(
    value,
  )
    ? value
    : 'application/octet-stream';
}

/** Rendered inline only for passive content types; everything else downloads. */
export function contentDisposition(contentType: string): 'inline' | 'attachment' {
  const type = contentType.split(';', 1)[0]!.trim().toLowerCase();
  return INLINE_SAFE_TYPES.has(type) ? 'inline' : 'attachment';
}

async function storeUpload(app: FastifyInstance, request: FastifyRequest) {
  const file = await request.file();
  if (!file) throw new AppError('VALIDATION_ERROR', { field: 'file' });

  const id = crypto.randomUUID();
  let size = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      cb(null, chunk);
    },
  });
  try {
    await app.storage.put(id, file.file.compose(counter));
  } catch {
    throw new AppError('VALIDATION_ERROR', { field: 'file', reason: 'too large or unreadable' });
  }
  if (file.file.truncated) {
    await app.storage.delete(id).catch(() => {});
    throw new AppError('PAYLOAD_TOO_LARGE', { field: 'file' });
  }
  return { file, id, size, contentType: sanitizeContentType(file.mimetype) };
}

async function assertInlineImage(app: FastifyInstance, storageKey: string, contentType: string) {
  if (INLINE_IMAGE_TYPES.has(contentType)) return;
  await app.storage.delete(storageKey).catch(() => {});
  throw new AppError('VALIDATION_ERROR', { field: 'file' });
}

export const attachmentsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/issues/:issueKey/attachments',
    { schema: { params: issueParams, response: { 200: attachmentListSchema } } },
    async (request) => {
      const parsed = parseIssueKey(request.params.issueKey);
      if (!parsed) throw new AppError('NOT_FOUND');
      const access = await requireProject(request, { key: parsed.projectKey }, 'project.view');
      const issue = await findIssue(app.db, access.project.id, parsed.number);
      const rows = await app.db
        .select()
        .from(attachments)
        .where(and(eq(attachments.issueId, issue.id), eq(attachments.inline, false)))
        .orderBy(asc(attachments.createdAt));
      return { attachments: rows.map(toDto) };
    },
  );

  app.post(
    '/issues/:issueKey/attachments',
    { schema: { params: issueParams, querystring: issueUploadQuery } },
    async (request, reply) => {
      const parsed = parseIssueKey(request.params.issueKey);
      if (!parsed) throw new AppError('NOT_FOUND');
      const access = await requireProject(request, { key: parsed.projectKey }, 'issues.write');
      const issue = await findIssue(app.db, access.project.id, parsed.number);
      const inline = request.query.inline === 'true';

      const upload = await storeUpload(app, request);
      if (inline) await assertInlineImage(app, upload.id, upload.contentType);
      const [row] = await app.db
        .insert(attachments)
        .values({
          id: upload.id,
          issueId: issue.id,
          inline,
          uploaderId: access.user.id,
          filename: (upload.file.filename || 'file').slice(0, 255),
          contentType: upload.contentType,
          size: upload.size,
          storageKey: upload.id,
        })
        .returning();
      if (!inline)
        app.events.publish({ type: 'issue.changed', projectKey: access.project.key, issueId: issue.id });
      return reply.status(201).send(toDto(row!));
    },
  );

  app.post('/pages/:pageId/attachments', { schema: { params: pageParams } }, async (request, reply) => {
    const [page] = await app.db.select().from(pages).where(eq(pages.id, request.params.pageId)).limit(1);
    if (!page) throw new AppError('NOT_FOUND');
    const access = await requireProject(request, { id: page.projectId }, 'issues.write');

    const upload = await storeUpload(app, request);
    await assertInlineImage(app, upload.id, upload.contentType);
    const [row] = await app.db
      .insert(attachments)
      .values({
        id: upload.id,
        pageId: page.id,
        inline: true,
        uploaderId: access.user.id,
        filename: (upload.file.filename || 'file').slice(0, 255),
        contentType: upload.contentType,
        size: upload.size,
        storageKey: upload.id,
      })
      .returning();
    return reply.status(201).send(toDto(row!));
  });

  app.get('/attachments/:id', { schema: { params: idParams } }, async (request, reply) => {
    const { user } = requireAuth(request);
    const { attachment, project } = await loadAttachment(app, request.params.id);
    await loadProjectAccess(app.db, user, eq(projects.id, project.id));

    const disposition = contentDisposition(attachment.contentType);
    reply.header('content-type', attachment.contentType);
    reply.header('x-content-type-options', 'nosniff');
    reply.header(
      'content-disposition',
      `${disposition}; filename*=UTF-8''${encodeURIComponent(attachment.filename)}`,
    );
    return reply.send(await app.storage.get(attachment.storageKey));
  });

  app.delete('/attachments/:id', { schema: { params: idParams } }, async (request, reply) => {
    const { user } = requireAuth(request);
    const { attachment, project } = await loadAttachment(app, request.params.id);
    const access = await loadProjectAccess(app.db, user, eq(projects.id, project.id));
    assertProjectWritable(project);
    const canDelete = attachment.uploaderId === user.id || access.role === 'admin';
    if (!canProject(access.role, 'issues.write') || !canDelete) throw new AppError('FORBIDDEN');
    await app.storage.delete(attachment.storageKey).catch(() => {});
    await app.db.delete(attachments).where(eq(attachments.id, attachment.id));
    if (attachment.issueId && !attachment.inline) {
      app.events.publish({ type: 'issue.changed', projectKey: project.key, issueId: attachment.issueId });
    }
    return reply.status(204).send();
  });
};
