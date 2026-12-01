import type { Config } from '../config.ts';
import { createTransporter, type Emailer, type EmailMessage } from './email.ts';

const QUEUE = 'email';

export type EmailQueue = { emailer: Emailer; stop: () => Promise<void> };

/**
 * pg-boss backed email queue: `send` only inserts a job row, a worker delivers via SMTP.
 * Returns null when SMTP is not configured.
 */
export async function startEmailQueue(
  config: Config,
  logger?: { error: (obj: { err: unknown }, message: string) => void },
): Promise<EmailQueue | null> {
  const transporter = createTransporter(config);
  if (!transporter) return null;
  const { PgBoss } = await import('pg-boss');
  const boss = new PgBoss({ connectionString: config.DATABASE_URL });
  await boss.start();
  await boss.createQueue(QUEUE, { retryLimit: 5, retryDelay: 60, retryBackoff: true });
  const from = config.SMTP_FROM || config.SMTP_USER;
  // Handle one job at a time so a rethrown failure never retries an already-delivered batch sibling.
  await boss.work(QUEUE, { batchSize: 1 }, async (jobs) => {
    for (const job of Array.isArray(jobs) ? jobs : [jobs]) {
      const message = job.data as EmailMessage;
      try {
        await transporter.sendMail({ from, ...message });
      } catch (error) {
        // Log before rethrowing so pg-boss marks the job for retry.
        if (logger) logger.error({ err: error }, 'Failed to send email');
        else console.error('Failed to send email', error);
        throw error;
      }
    }
  });
  return {
    emailer: {
      send(message: EmailMessage) {
        return boss
          .send(QUEUE, message, { retryLimit: 5, retryDelay: 60, retryBackoff: true })
          .then(() => undefined);
      },
    },
    stop: () => boss.stop({ graceful: true }),
  };
}
