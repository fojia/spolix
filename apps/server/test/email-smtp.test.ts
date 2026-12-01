import type { AddressInfo } from 'node:net';
import { SMTPServer } from 'smtp-server';
import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { createDirectEmailer } from '../src/lib/email.ts';
import { startEmailQueue } from '../src/lib/queue.ts';
import { TEST_DATABASE_URL } from './env.ts';
import { client, createProject, setupTeam, setupWorkspace, useTestApp } from './helpers.ts';

const SMTP_USER = 'mailer';
const SMTP_PASS = 'correct-password';
const SMTP_FROM = 'no-reply@example.test';
const APP_URL = 'http://app.example.test';

let acceptedPassword = SMTP_PASS;
const received: { raw: string; recipients: string[] }[] = [];

const smtp = new SMTPServer({
  logger: false,
  disabledCommands: ['STARTTLS'],
  authOptional: false,
  onAuth(auth, _session, callback) {
    if (auth.username === SMTP_USER && auth.password === acceptedPassword)
      return callback(null, { user: SMTP_USER });
    return callback(new Error('Invalid SMTP credentials'));
  },
  onData(stream, session, callback) {
    let raw = '';
    stream.on('data', (chunk) => (raw += chunk));
    stream.on('end', () => {
      received.push({ raw, recipients: (session.envelope?.rcptTo ?? []).map((r) => r.address) });
      callback();
    });
  },
});
await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve));
const smtpPort = (smtp.server.address() as AddressInfo).port;

const env = {
  DATABASE_URL: TEST_DATABASE_URL,
  NODE_ENV: 'test',
  APP_URL,
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: String(smtpPort),
  SMTP_SECURE: 'false',
  SMTP_USER,
  SMTP_PASS,
  SMTP_FROM,
};
const emailQueue = await startEmailQueue(loadConfig(env));
if (!emailQueue) throw new Error('email queue did not start');
const { app, db } = await useTestApp({ env, emailer: emailQueue.emailer });

afterAll(async () => {
  await emailQueue.stop();
  await new Promise<void>((resolve) => smtp.close(resolve));
});

async function waitFor(condition: () => boolean, timeout = 15000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for SMTP delivery');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function header(raw: string, name: string) {
  const match = raw.match(new RegExp(`^${name}:[ \\t]*([^\\r\\n]*(?:\\r?\\n[ \\t]+[^\\r\\n]*)*)`, 'im'));
  return match?.[1]?.replace(/\r?\n[ \t]+/g, ' ').trim() ?? '';
}

function decodeMimeWords(value: string) {
  // Whitespace between adjacent encoded words is transport folding, not part of the text.
  return value
    .replace(/(\?=)\s+(=\?)/gi, '$1$2')
    .replace(/=\?utf-8\?([bq])\?([^?]+)\?=/gi, (_all, encoding: string, encoded: string) => {
      if (encoding.toUpperCase() === 'B') return Buffer.from(encoded, 'base64').toString('utf8');
      return encoded
        .replace(/_/g, ' ')
        .replace(/=([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    });
}

function bodyText(raw: string) {
  const body = raw
    .split(/\r?\n\r?\n/)
    .slice(1)
    .join('\n');
  if (/^content-transfer-encoding:\s*base64/im.test(raw))
    return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
  return body
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

const forRecipient = (email: string) => received.filter((m) => m.recipients.includes(email));

describe('SMTP integration', () => {
  it('delivers invitation email through the real SMTP protocol', async () => {
    const adminCookie = await setupWorkspace(app);
    const admin = client(app, adminCookie);

    const created = await admin.ok('POST', '/invitations', {
      email: 'invitee@example.com',
      workspaceRole: 'member',
    });
    expect(created.invitation.email).toBe('invitee@example.com');

    await waitFor(() => forRecipient('invitee@example.com').length > 0);
    const message = forRecipient('invitee@example.com')[0]!;
    expect(header(message.raw, 'From')).toBe(SMTP_FROM);
    expect(decodeMimeWords(header(message.raw, 'Subject'))).toBe("[Spolix] You've been invited to Acme");
    expect(bodyText(message.raw)).toContain(`${APP_URL}/invite/`);
  });

  it('sends mail through the direct emailer when queuing is not used', async () => {
    const direct = createDirectEmailer(loadConfig(env));
    expect(direct).not.toBeNull();
    expect(createDirectEmailer(loadConfig({ ...env, SMTP_HOST: '' }))).toBeNull();
    await direct!.send({ to: 'direct@example.com', subject: 'Direct', text: 'direct body' });
    await waitFor(() => forRecipient('direct@example.com').length > 0);
    expect(header(forRecipient('direct@example.com')[0]!.raw, 'From')).toBe(SMTP_FROM);
  });

  it('delivers a Russian localized comment notification to a watcher', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Task' });
    await member.ok('PUT', `/issues/${issue.key}/watch`, { watched: true });

    await admin.ok('POST', `/issues/${issue.key}/comments`, {
      body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }] },
    });

    await waitFor(() =>
      forRecipient('member@example.com').some((m) =>
        decodeMimeWords(header(m.raw, 'Subject')).includes('Новый комментарий в WEB-1'),
      ),
    );
    const message = forRecipient('member@example.com').find((m) =>
      decodeMimeWords(header(m.raw, 'Subject')).includes('Новый комментарий в WEB-1'),
    )!;
    expect(decodeMimeWords(header(message.raw, 'Subject'))).toBe('[Spolix] Новый комментарий в WEB-1');
    expect(header(message.raw, 'From')).toBe(SMTP_FROM);
  });

  it('keeps the API successful when SMTP authentication fails and logs the delivery failure', async () => {
    const adminCookie = await setupWorkspace(app);
    const admin = client(app, adminCookie);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    acceptedPassword = 'other-password';
    try {
      const created = await admin.call('POST', '/invitations', {
        email: 'wrong-creds@example.com',
        workspaceRole: 'member',
      });
      expect(created.status).toBe(200);
      await waitFor(() =>
        errorSpy.mock.calls.some((call) => String(call[0]).includes('Failed to send email')),
      );
      expect(forRecipient('wrong-creds@example.com')).toEqual([]);
      let state = '';
      for (let i = 0; i < 40 && !['retry', 'failed'].includes(state); i++) {
        const result = await db.execute(
          sql`select state from pgboss.job where data->>'to' = 'wrong-creds@example.com' order by created_on desc limit 1`,
        );
        state = String((result as unknown as { rows: { state?: string }[] }).rows[0]?.state ?? '');
        if (!['retry', 'failed'].includes(state)) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(['retry', 'failed']).toContain(state);
    } finally {
      acceptedPassword = SMTP_PASS;
      errorSpy.mockRestore();
    }
  });
});
