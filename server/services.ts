import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { db } from './db.js';

export interface IntegrationStatus {
  smtpConfigured: boolean;
  smtpHost: string;
  stripeConfigured: boolean;
  stripeWebhookConfigured: boolean;
}

export function getIntegrationStatus(): IntegrationStatus {
  const smtpHost = (process.env.SMTP_HOST ?? '').trim();
  const smtpUser = (process.env.SMTP_USER ?? '').trim();
  const smtpPass = (process.env.SMTP_PASS ?? '').trim();
  const stripeSecret = (process.env.STRIPE_SECRET_KEY ?? '').trim();
  const stripeWebhook = (process.env.STRIPE_WEBHOOK_SECRET ?? '').trim();

  return {
    smtpConfigured: Boolean(smtpHost && smtpUser && smtpPass),
    smtpHost: smtpHost ? smtpHost : 'Not configured',
    stripeConfigured: Boolean(stripeSecret && !stripeSecret.includes('MY_')),
    stripeWebhookConfigured: Boolean(stripeWebhook && !stripeWebhook.includes('MY_')),
  };
}

export async function dispatchEmailNotification(params: {
  recipient: string;
  subject: string;
  body: string;
  eventType: string;
}): Promise<{ status: 'sent' | 'not_configured' | 'failed'; error?: string }> {
  const now = new Date().toISOString();
  const status = getIntegrationStatus();

  if (!params.recipient) {
    return { status: 'not_configured' };
  }

  if (!status.smtpConfigured) {
    db.prepare(
      `INSERT INTO notifications (channel, recipient, subject, body, event_type, delivery_status, error_message, created_at)
       VALUES ('email', ?, ?, ?, ?, 'not_configured', 'SMTP_HOST/SMTP_USER/SMTP_PASS not configured', ?)`
    ).run(params.recipient, params.subject, params.body, params.eventType, now);
    return { status: 'not_configured', error: 'SMTP credentials not configured' };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || '587'),
      secure: Number(process.env.SMTP_PORT || '587') === 465,
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });
    await transporter.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: params.recipient,
      subject: params.subject,
      text: params.body,
    });
    db.prepare(
      `INSERT INTO notifications (channel, recipient, subject, body, event_type, delivery_status, created_at)
       VALUES ('email', ?, ?, ?, ?, 'sent', ?)`
    ).run(params.recipient, params.subject, params.body, params.eventType, now);
    return { status: 'sent' };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'SMTP delivery failed';
    db.prepare(
      `INSERT INTO notifications (channel, recipient, subject, body, event_type, delivery_status, error_message, created_at)
       VALUES ('email', ?, ?, ?, ?, 'failed', ?, ?)`
    ).run(params.recipient, params.subject, params.body, params.eventType, message, now);
    return { status: 'failed', error: message };
  }
}

export async function verifyStripePaymentIntent(paymentIntentId: string): Promise<{
  verified: boolean;
  configured: boolean;
  status?: string;
  amountCents?: number;
  error?: string;
}> {
  const stripeKey = (process.env.STRIPE_SECRET_KEY ?? '').trim();
  if (!stripeKey || stripeKey.includes('MY_')) {
    return {
      verified: false,
      configured: false,
      error: 'Payment gateway is not configured (STRIPE_SECRET_KEY missing).',
    };
  }

  try {
    const resp = await fetch(`https://api.stripe.com/v1/payment_intents/${encodeURIComponent(paymentIntentId)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${stripeKey}`,
      },
    });
    if (!resp.ok) {
      return {
        verified: false,
        configured: true,
        error: `Gateway verification returned HTTP ${resp.status}`,
      };
    }
    const data = (await resp.json()) as { status?: string; amount_received?: number; amount?: number };
    return {
      verified: data.status === 'succeeded',
      configured: true,
      status: data.status,
      amountCents: data.amount_received ?? data.amount,
    };
  } catch (err) {
    return {
      verified: false,
      configured: true,
      error: err instanceof Error ? err.message : 'Gateway verification error',
    };
  }
}

export function verifyStripeWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  webhookSecret: string
): boolean {
  if (!signatureHeader || !webhookSecret) return false;
  const parts = Object.fromEntries(
    signatureHeader.split(',').map((pair) => {
      const [k, v] = pair.split('=');
      return [k?.trim(), v?.trim()];
    })
  );
  const timestamp = parts.t;
  const v1 = parts.v1;
  if (!timestamp || !v1) return false;
  const payload = `${timestamp}.${rawBody.toString('utf8')}`;
  const expected = crypto.createHmac('sha256', webhookSecret).update(payload).digest('hex');
  if (v1.length !== expected.length || !/^[0-9a-f]+$/i.test(v1)) return false;
  const a = Buffer.from(v1, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}
