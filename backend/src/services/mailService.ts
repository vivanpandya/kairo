import type { AppConfig } from '../config/env.js';
import type { AppLogger } from '../config/logger.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  kind: 'verify-email' | 'password-reset' | 'security-notice';
  sentAt: Date;
  /** Parsed token link strictly for in-memory test inspection — never logged. */
  actionUrl?: string;
}

export interface MailAdapter {
  send(message: MailMessage): Promise<void>;
}

/**
 * Isolated in-memory mail sink for local development and automated tests.
 * Never exposed through any HTTP endpoint.
 */
export class InMemoryMailAdapter implements MailAdapter {
  public readonly sent: MailMessage[] = [];

  async send(message: MailMessage): Promise<void> {
    this.sent.push(message);
    // Bound memory growth in long local dev sessions.
    if (this.sent.length > 200) {
      this.sent.splice(0, this.sent.length - 200);
    }
  }

  clear(): void {
    this.sent.length = 0;
  }

  findLatestFor(email: string, kind: MailMessage['kind']): MailMessage | undefined {
    const normalized = email.trim().toLowerCase();
    for (let i = this.sent.length - 1; i >= 0; i -= 1) {
      const msg = this.sent[i];
      if (msg && msg.to.toLowerCase() === normalized && msg.kind === kind) {
        return msg;
      }
    }
    return undefined;
  }
}

/**
 * Production outbound mail adapter using a configured HTTPS webhook provider
 * with bearer API key authentication.
 */
export class WebhookMailAdapter implements MailAdapter {
  constructor(
    private readonly config: AppConfig,
    private readonly logger: AppLogger,
  ) {}

  async send(message: MailMessage): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(this.config.mailWebhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.mailApiKey}`,
        },
        body: JSON.stringify({
          from: this.config.mailFrom,
          to: message.to,
          subject: message.subject,
          text: message.text,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        this.logger.warn({ status: res.status }, 'Outbound mail webhook returned non-OK status');
        throw new Error('Mail delivery failed.');
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

export class MailService {
  private readonly primaryOrigin: string;

  constructor(
    private readonly config: AppConfig,
    private readonly adapter: MailAdapter,
  ) {
    this.primaryOrigin = config.allowedOrigins[0] ?? 'http://localhost:3000';
  }

  /**
   * Uses a URL fragment (#token=...) so raw tokens are not sent to servers in
   * HTTP requests, access logs, or Referer headers.
   */
  private buildFragmentLink(path: '/verify-email' | '/reset-password', token: string): string {
    return `${this.primaryOrigin}${path}#token=${encodeURIComponent(token)}`;
  }

  async sendVerificationEmail(to: string, token: string): Promise<void> {
    const url = this.buildFragmentLink('/verify-email', token);
    await this.adapter.send({
      to,
      kind: 'verify-email',
      subject: 'Confirm your Kairo account',
      text: [
        'Welcome to Kairo.',
        '',
        `Open the link below within ${this.config.emailVerifyTtlMinutes} minutes to verify your email and set your passphrase:`,
        url,
        '',
        'If you did not request this, you can safely ignore this message.',
      ].join('\n'),
      sentAt: new Date(),
      actionUrl: url,
    });
  }

  async sendPasswordResetEmail(to: string, token: string): Promise<void> {
    const url = this.buildFragmentLink('/reset-password', token);
    await this.adapter.send({
      to,
      kind: 'password-reset',
      subject: 'Reset your Kairo passphrase',
      text: [
        'A password reset was requested for your Kairo account.',
        '',
        `Open the link below within ${this.config.passwordResetTtlMinutes} minutes to set a new passphrase:`,
        url,
        '',
        'If you did not request this, no change has been made.',
      ].join('\n'),
      sentAt: new Date(),
      actionUrl: url,
    });
  }

  async sendSecurityNotice(to: string, subject: string, body: string): Promise<void> {
    await this.adapter.send({
      to,
      kind: 'security-notice',
      subject,
      text: body,
      sentAt: new Date(),
    });
  }
}

export function createMailAdapter(config: AppConfig, logger: AppLogger): MailAdapter {
  if (config.mailTransport === 'webhook') {
    return new WebhookMailAdapter(config, logger);
  }
  return new InMemoryMailAdapter();
}
