import type { Config } from '../config.ts';
import nodemailer, { type Transporter } from 'nodemailer';

export type EmailMessage = { to: string; subject: string; text: string; html?: string };

/** Sends a single email; implementations may queue instead of sending synchronously. */
export type Emailer = { send(message: EmailMessage): Promise<void> };

export function createTransporter(config: Config): Transporter | null {
  if (!config.SMTP_HOST) return null;
  return nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASS } : undefined,
  });
}

export function createDirectEmailer(config: Config): Emailer | null {
  const transporter = createTransporter(config);
  if (!transporter) return null;
  const from = config.SMTP_FROM || config.SMTP_USER;
  return {
    async send(message) {
      await transporter.sendMail({ from, ...message });
    },
  };
}
