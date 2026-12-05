import crypto from 'node:crypto';
import path from 'node:path';

export type AlertLevel = 'normal' | 'low_stock' | 'critical' | 'out_of_stock';
export type PaymentMethod = 'cod' | 'card';
export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'refunded';
export type AvailabilityType = 'ready_made' | 'made_to_order' | 'customizable';
export type OrderStatus =
  | 'pending'
  | 'confirmed'
  | 'processing'
  | 'shipped'
  | 'delivered'
  | 'cancelled'
  | 'returned';

export interface PricedLineItem {
  unitPriceCents: number;
  quantity: number;
  lineDiscountCents?: number;
}

export interface OrderTotals {
  subtotalCents: number;
  deliveryCents: number;
  discountCents: number;
  totalCents: number;
}

export function calculateOrderTotals(
  items: PricedLineItem[],
  deliveryFeeCents: number,
  freeShippingThresholdCents: number,
  orderDiscountCents = 0
): OrderTotals {
  let subtotalCents = 0;
  let itemDiscounts = 0;
  for (const item of items) {
    const qty = Math.max(0, Math.floor(item.quantity));
    const unit = Math.max(0, Math.round(item.unitPriceCents));
    const lineGross = unit * qty;
    const lineDiscount = Math.min(lineGross, Math.max(0, Math.round(item.lineDiscountCents ?? 0)));
    subtotalCents += lineGross - lineDiscount;
    itemDiscounts += lineDiscount;
  }

  const normalizedOrderDiscount = Math.min(subtotalCents, Math.max(0, Math.round(orderDiscountCents)));
  const qualifiesFreeShipping =
    freeShippingThresholdCents > 0 && subtotalCents >= freeShippingThresholdCents;
  const deliveryCents = items.length === 0 || qualifiesFreeShipping ? 0 : Math.max(0, Math.round(deliveryFeeCents));
  const totalCents = Math.max(0, subtotalCents - normalizedOrderDiscount + deliveryCents);

  return {
    subtotalCents,
    deliveryCents,
    discountCents: itemDiscounts + normalizedOrderDiscount,
    totalCents,
  };
}

export function computeAlertLevel(
  availableQty: number,
  thresholdQty: number,
  availabilityType: AvailabilityType = 'ready_made'
): AlertLevel {
  const stock = Math.floor(availableQty);
  const threshold = Math.max(0, Math.floor(thresholdQty));
  if (stock <= 0) {
    return availabilityType === 'ready_made' ? 'out_of_stock' : 'low_stock';
  }
  if (threshold === 0) {
    return 'normal';
  }
  const criticalCutoff = Math.max(1, Math.floor(threshold * 0.4));
  if (stock <= criticalCutoff) {
    return 'critical';
  }
  if (stock <= threshold) {
    return 'low_stock';
  }
  return 'normal';
}

export function shouldEmitInventoryAlert(params: {
  previousLevel: AlertLevel | null;
  nextLevel: AlertLevel;
  lastAlertTimestampMs: number | null;
  lastAlertAcknowledged: boolean;
  nowMs: number;
  reminderIntervalMs?: number;
}): boolean {
  const {
    previousLevel,
    nextLevel,
    lastAlertTimestampMs,
    lastAlertAcknowledged,
    nowMs,
    reminderIntervalMs = 24 * 60 * 60 * 1000,
  } = params;

  if (nextLevel === 'normal') {
    return false;
  }
  if (!previousLevel || previousLevel !== nextLevel) {
    return true;
  }
  if (!lastAlertAcknowledged && lastAlertTimestampMs !== null) {
    return nowMs - lastAlertTimestampMs >= reminderIntervalMs;
  }
  return false;
}

export function generateReference(prefix: string): string {
  const datePart = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  const randomPart = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${datePart}-${randomPart}`;
}

export function scryptHashPassword(password: string, existingSalt?: string): { salt: string; hash: string } {
  const salt = existingSalt ?? crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

export function verifyScryptPassword(password: string, salt: string, expectedHash: string): boolean {
  if (!password || !salt || !expectedHash || !/^[0-9a-f]+$/i.test(expectedHash)) {
    return false;
  }
  const actualBuf = crypto.scryptSync(password, salt, 64);
  if (expectedHash.length !== actualBuf.length * 2) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function signSessionToken(payload: string, secret: string): string {
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

export function verifySignedSessionToken(token: string, secret: string): string | null {
  const dotIdx = token.lastIndexOf('.');
  if (dotIdx <= 0) return null;
  const payload = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  if (providedSig.length !== expectedSig.length || !/^[0-9a-f]+$/i.test(providedSig)) {
    return null;
  }
  const a = Buffer.from(providedSig, 'hex');
  const b = Buffer.from(expectedSig, 'hex');
  if (a.length !== b.length || a.length === 0) return null;
  if (!crypto.timingSafeEqual(a, b)) return null;
  return payload;
}

// ==========================================
// RFC 6238 TOTP MFA (Pure Node Crypto)
// ==========================================
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(str: string): Buffer {
  const cleaned = str.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

export function generateTotpCode(secretBase32: string, timeMs = Date.now(), stepSeconds = 30): string {
  const key = base32Decode(secretBase32);
  const counter = Math.floor(timeMs / 1000 / stepSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(
  secretBase32: string,
  code: string,
  timeMs = Date.now(),
  windowSteps = 1
): boolean {
  const normalized = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalized) || !secretBase32) return false;
  for (let offset = -windowSteps; offset <= windowSteps; offset++) {
    const expected = generateTotpCode(secretBase32, timeMs + offset * 30_000);
    if (crypto.timingSafeEqual(Buffer.from(normalized), Buffer.from(expected))) {
      return true;
    }
  }
  return false;
}

export function buildOtpAuthUri(account: string, issuer: string, secretBase32: string): string {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${encodeURIComponent(
    secretBase32
  )}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;
}

export function generateRecoveryCodes(count = 6): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const raw = crypto.randomBytes(4).toString('hex').toUpperCase();
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`);
  }
  return codes;
}

// ==========================================
// CSV, Validation, & Magic-Byte File Security
// ==========================================
export function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

export function hasUnsafeObjectKeys(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false;
  for (const key of Object.keys(obj)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return true;
    }
    const val = (obj as Record<string, unknown>)[key];
    if (val && typeof val === 'object' && hasUnsafeObjectKeys(val)) {
      return true;
    }
  }
  return false;
}

export interface CheckoutInput {
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  deliveryAddress: string;
  city: string;
  notes?: string;
  paymentMethod: PaymentMethod;
  idempotencyKey: string;
}

export function validateCheckoutPayload(input: Partial<CheckoutInput>): {
  valid: boolean;
  errors: string[];
  normalized?: CheckoutInput;
} {
  const errors: string[] = [];
  const customerName = String(input.customerName ?? '').trim();
  const customerPhone = String(input.customerPhone ?? '').trim();
  const customerEmail = String(input.customerEmail ?? '').trim();
  const deliveryAddress = String(input.deliveryAddress ?? '').trim();
  const city = String(input.city ?? '').trim();
  const notes = String(input.notes ?? '').trim();
  const paymentMethod = input.paymentMethod === 'card' ? 'card' : input.paymentMethod === 'cod' ? 'cod' : null;
  const idempotencyKey = String(input.idempotencyKey ?? '').trim();

  if (customerName.length < 2) errors.push('Full name must be at least 2 characters.');
  if (customerPhone.replace(/\D/g, '').length < 7) errors.push('A valid phone number is required.');
  if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
    errors.push('Email address format is invalid.');
  }
  if (deliveryAddress.length < 5) errors.push('Delivery address must be at least 5 characters.');
  if (city.length < 2) errors.push('City is required.');
  if (!paymentMethod) errors.push('Select a valid payment method (Cash on Delivery or Card).');
  if (idempotencyKey.length < 8) errors.push('Checkout idempotency key is missing.');

  if (errors.length > 0 || !paymentMethod) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    normalized: {
      customerName,
      customerPhone,
      customerEmail,
      deliveryAddress,
      city,
      notes,
      paymentMethod,
      idempotencyKey,
    },
  };
}

export const ALLOWED_UPLOAD_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'text/plain',
]);

export const ALLOWED_UPLOAD_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.pdf', '.txt']);

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export function validateUploadFile(mimeType: string, originalName: string, sizeBytes: number): {
  valid: boolean;
  error?: string;
} {
  const ext = path.extname(originalName).toLowerCase();
  if (!ALLOWED_UPLOAD_MIME_TYPES.has(mimeType) || !ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
    return { valid: false, error: 'Unsupported file type. Allowed: JPG, PNG, WEBP, PDF, TXT.' };
  }
  if (sizeBytes <= 0 || sizeBytes > MAX_UPLOAD_BYTES) {
    return { valid: false, error: 'File size must be between 1 byte and 5 MB.' };
  }
  return { valid: true };
}

export function verifyUploadMagicBytes(buffer: Buffer, originalName: string): {
  valid: boolean;
  error?: string;
} {
  const ext = path.extname(originalName).toLowerCase();
  if (buffer.length < 4) {
    return { valid: false, error: 'Uploaded file is empty or corrupted.' };
  }

  if (ext === '.jpg' || ext === '.jpeg') {
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return { valid: true };
    }
    return { valid: false, error: 'File content does not match JPEG signature.' };
  }

  if (ext === '.png') {
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (buffer.length >= 8 && buffer.subarray(0, 8).equals(pngSig)) {
      return { valid: true };
    }
    return { valid: false, error: 'File content does not match PNG signature.' };
  }

  if (ext === '.webp') {
    if (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return { valid: true };
    }
    return { valid: false, error: 'File content does not match WEBP signature.' };
  }

  if (ext === '.pdf') {
    if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
      return { valid: true };
    }
    return { valid: false, error: 'File content does not match PDF signature.' };
  }

  if (ext === '.txt') {
    if (buffer.includes(0)) {
      return { valid: false, error: 'Binary content is not allowed in text files.' };
    }
    const text = buffer.toString('utf8');
    if (/<script|<iframe|<object|javascript:/i.test(text)) {
      return { valid: false, error: 'Executable or HTML script tags are blocked in text uploads.' };
    }
    return { valid: true };
  }

  return { valid: false, error: 'Unrecognized file extension.' };
}

export function formatMoney(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function computeAdminEnvDigest(envPassword: string): string {
  const trimmed = envPassword.trim();
  if (!trimmed) return '';
  return crypto.createHmac('sha256', 'maison-apex-env-provision').update(trimmed).digest('hex');
}

export function shouldProvisionAdminFromEnv(params: {
  passwordSource: string;
  envInitial: string;
  envDigest: string;
  storedDigest: string;
}): boolean {
  const trimmed = params.envInitial.trim();
  if (!trimmed) return false;
  const envChangedOrNew = Boolean(params.envDigest && params.envDigest !== params.storedDigest);
  return (
    params.passwordSource === 'unset' ||
    params.passwordSource !== 'custom_changed' ||
    envChangedOrNew
  );
}

function normalizeHostEntry(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed.startsWith('http://') || trimmed.startsWith('https://') ? trimmed : `https://${trimmed}`).host;
  } catch {
    return '';
  }
}

export function isAllowedOriginHost(params: {
  origin: string;
  hostHeader?: string;
  appUrl?: string;
  vercelUrl?: string;
  vercelProdUrl?: string;
}): boolean {
  try {
    const parsedOrigin = new URL(params.origin);
    const hostHeader = String(params.hostHeader ?? '').split(',')[0].trim();
    if (hostHeader && parsedOrigin.host === hostHeader) {
      return true;
    }
    const candidates = [params.appUrl ?? '', params.vercelUrl ?? '', params.vercelProdUrl ?? '']
      .map(normalizeHostEntry)
      .filter(Boolean);
    return candidates.includes(parsedOrigin.host);
  } catch {
    return false;
  }
}

