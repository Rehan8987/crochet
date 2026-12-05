import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { AuthenticatedAdminRequest, createAdminRouter } from './server/adminRoutes.js';
import {
  db,
  ensureAdminAndConfig,
  getStoreConfig,
  initSchema,
  logAudit,
  placeConsolidatedOrder,
  syncCustomerRecordForOrder,
} from './server/db.js';
import {
  buildCsv,
  generateReference,
  hashToken,
  hasUnsafeObjectKeys,
  isAllowedOriginHost,
  scryptHashPassword,
  signSessionToken,
  validateCheckoutPayload,
  validateUploadFile,
  verifyScryptPassword,
  verifySignedSessionToken,
  verifyTotpCode,
  verifyUploadMagicBytes,
} from './server/domain.js';
import {
  dispatchEmailNotification,
  getIntegrationStatus,
  verifyStripePaymentIntent,
  verifyStripeWebhookSignature,
} from './server/services.js';

dotenv.config();
initSchema();
ensureAdminAndConfig();

const PORT = Number(process.env.PORT || '3000');
const SESSION_SECRET = (process.env.SESSION_SECRET ?? '').trim() || crypto.randomBytes(32).toString('hex');
const UPLOAD_DIR = process.env.VERCEL
  ? '/tmp/maison-apex-uploads'
  : path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      const safeName = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
      cb(null, safeName);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const check = validateUploadFile(file.mimetype, file.originalname, 1024);
    if (!check.valid) {
      cb(new Error(check.error || 'Unsupported file upload'));
      return;
    }
    cb(null, true);
  },
});

const SESSION_IDLE_MS = 30 * 60 * 1000;
const endpointHits = new Map<string, number[]>();

function checkEndpointRateLimit(bucket: string, ip: string, maxRequests: number, windowMs: number): boolean {
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const timestamps = (endpointHits.get(key) ?? []).filter((ts) => now - ts < windowMs);
  if (timestamps.length >= maxRequests) {
    endpointHits.set(key, timestamps);
    return false;
  }
  timestamps.push(now);
  endpointHits.set(key, timestamps);
  return true;
}

interface SessionContext {
  subjectType: 'admin' | 'customer' | 'admin_mfa_pending';
  subjectId: number;
  role: 'admin' | 'customer' | 'mfa_pending';
  name: string;
  email: string;
  mustChangePassword?: boolean;
}

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || '0.0.0.0';
}

function checkRateLimit(identifier: string, ipAddress: string, maxFailures = 5, windowMinutes = 15): {
  allowed: boolean;
  retryAfterSeconds: number;
} {
  const cutoff = new Date(Date.now() - windowMinutes * 60 * 1000).toISOString();
  const row = db
    .prepare(
      `SELECT COUNT(*) AS c, MAX(created_at) AS latest
       FROM login_attempts
       WHERE identifier = ? AND ip_address = ? AND success = 0 AND created_at >= ?`
    )
    .get(identifier, ipAddress, cutoff) as { c: number; latest: string | null };

  if (row.c >= maxFailures && row.latest) {
    const elapsed = (Date.now() - Date.parse(row.latest)) / 1000;
    const retryAfterSeconds = Math.max(10, Math.ceil(windowMinutes * 60 - elapsed));
    return { allowed: false, retryAfterSeconds };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

function recordLoginAttempt(identifier: string, ipAddress: string, success: boolean): void {
  if (success) {
    db.prepare(`DELETE FROM login_attempts WHERE identifier = ? AND ip_address = ? AND success = 0`).run(
      identifier,
      ipAddress
    );
  }
  db.prepare(`INSERT INTO login_attempts (identifier, ip_address, success, created_at) VALUES (?, ?, ?, ?)`).run(
    identifier,
    ipAddress,
    success ? 1 : 0,
    new Date().toISOString()
  );
}

function resolveBearerSession(req: Request, allowMfaPending = false): SessionContext | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const rawToken = authHeader.slice(7).trim();
  const verifiedPayload = verifySignedSessionToken(rawToken, SESSION_SECRET);
  if (!verifiedPayload) {
    return null;
  }
  const tokenHash = hashToken(rawToken);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const sessionRow = db
    .prepare(`SELECT id, subject_type, subject_id, role, last_active_at, created_at FROM sessions WHERE token_hash = ? AND expires_at > ?`)
    .get(tokenHash, now) as
    | {
        id: number;
        subject_type: 'admin' | 'customer' | 'admin_mfa_pending';
        subject_id: number;
        role: 'admin' | 'customer' | 'mfa_pending';
        last_active_at: string;
        created_at: string;
      }
    | undefined;

  if (!sessionRow) {
    return null;
  }

  // Enforce 30-minute inactivity session timeout
  const lastActiveMs = Date.parse(sessionRow.last_active_at || sessionRow.created_at);
  if (Number.isFinite(lastActiveMs) && nowMs - lastActiveMs > SESSION_IDLE_MS) {
    db.prepare(`DELETE FROM sessions WHERE id = ?`).run(sessionRow.id);
    return null;
  }

  if (sessionRow.subject_type === 'admin_mfa_pending' && sessionRow.role === 'mfa_pending') {
    if (!allowMfaPending) return null;
    const admin = db.prepare(`SELECT email FROM admins WHERE id = 1`).get() as { email: string } | undefined;
    if (!admin) return null;
    return {
      subjectType: 'admin_mfa_pending',
      subjectId: 1,
      role: 'mfa_pending',
      name: 'AMINA MALIK',
      email: admin.email,
    };
  }

  db.prepare(`UPDATE sessions SET last_active_at = ? WHERE id = ?`).run(now, sessionRow.id);

  if (sessionRow.subject_type === 'admin' && sessionRow.role === 'admin' && sessionRow.subject_id === 1) {
    const admin = db.prepare(`SELECT id, name, email, must_change_password FROM admins WHERE id = 1`).get() as
      | { id: number; name: string; email: string; must_change_password: number }
      | undefined;
    if (!admin) return null;
    return {
      subjectType: 'admin',
      subjectId: 1,
      role: 'admin',
      name: 'AMINA MALIK',
      email: admin.email,
      mustChangePassword: admin.must_change_password === 1,
    };
  }

  if (sessionRow.subject_type === 'customer' && sessionRow.role === 'customer') {
    const customer = db.prepare(`SELECT id, name, email FROM customers WHERE id = ?`).get(sessionRow.subject_id) as
      | { id: number; name: string; email: string | null }
      | undefined;
    if (!customer) return null;
    return {
      subjectType: 'customer',
      subjectId: customer.id,
      role: 'customer',
      name: customer.name,
      email: customer.email ?? '',
    };
  }

  return null;
}

function createSessionToken(
  subjectType: 'admin' | 'customer' | 'admin_mfa_pending',
  subjectId: number,
  role: 'admin' | 'customer' | 'mfa_pending',
  ipAddress: string,
  userAgent: string,
  ttlMs = 12 * 60 * 60 * 1000
): string {
  const nonce = crypto.randomBytes(24).toString('hex');
  const rawToken = signSessionToken(`${subjectType}:${subjectId}:${nonce}`, SESSION_SECRET);
  const tokenHash = hashToken(rawToken);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();

  db.prepare(
    `INSERT INTO sessions (token_hash, subject_type, subject_id, role, ip_address, user_agent, last_active_at, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(tokenHash, subjectType, subjectId, role, ipAddress, userAgent.slice(0, 200), now, expiresAt, now);

  return rawToken;
}

function requireAdmin(req: AuthenticatedAdminRequest, res: Response, next: NextFunction): void {
  const session = resolveBearerSession(req);
  if (!session) {
    res.status(401).json({ error: 'Administrator authentication required or session expired due to inactivity.' });
    return;
  }
  if (session.role !== 'admin' || session.subjectType !== 'admin' || session.subjectId !== 1) {
    logAudit('security', 'unauthorized_admin_attempt', 'route', req.originalUrl, { role: session.role }, getClientIp(req));
    res.status(403).json({ error: 'Forbidden. Administration is restricted exclusively to AMINA MALIK.' });
    return;
  }
  if (session.mustChangePassword) {
    res.status(403).json({
      error: 'Initial password change required before accessing administration operations.',
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
    return;
  }
  req.admin = { id: 1, name: 'AMINA MALIK', mustChangePassword: false };
  req.clientIp = getClientIp(req);
  next();
}

export async function createExpressApp(options: { attachVite?: boolean } = {}): Promise<express.Express> {
  const { attachVite = !process.env.VERCEL } = options;
  const app = express();
  app.set('trust proxy', true);

  // Security headers + strict CSP (preserves iframe embedding in AI Studio without X-Frame-Options)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self';"
    );
    next();
  });

  // Strict same-origin check on /api/* (no wildcard CORS)
  app.use('/api', (req, res, next) => {
    if (req.path === '/payments/stripe-webhook') {
      next();
      return;
    }
    const origin = req.headers.origin;
    if (origin) {
      const allowed = isAllowedOriginHost({
        origin,
        hostHeader: String(req.headers['x-forwarded-host'] || req.headers.host || ''),
        appUrl: process.env.APP_URL,
        vercelUrl: process.env.VERCEL_URL,
        vercelProdUrl: process.env.VERCEL_PROJECT_PRODUCTION_URL,
      });
      if (!allowed) {
        res.status(403).json({ error: 'Cross-origin API requests are blocked.' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Stripe webhook route needs raw body before express.json()
  app.post('/api/payments/stripe-webhook', express.raw({ type: 'application/json' }), (req, res) => {
    const webhookSecret = (process.env.STRIPE_WEBHOOK_SECRET ?? '').trim();
    if (!webhookSecret) {
      res.status(503).json({ error: 'Stripe webhook secret is not configured.' });
      return;
    }
    const sig = req.headers['stripe-signature'] as string | undefined;
    if (!verifyStripeWebhookSignature(req.body as Buffer, sig, webhookSecret)) {
      res.status(400).json({ error: 'Invalid Stripe webhook signature.' });
      return;
    }

    try {
      const event = JSON.parse((req.body as Buffer).toString('utf8')) as {
        type: string;
        data?: { object?: { id?: string; metadata?: { orderRef?: string }; last_payment_error?: { message?: string } } };
      };
      const obj = event.data?.object;
      const orderRef = obj?.metadata?.orderRef;
      const now = new Date().toISOString();

      if (orderRef) {
        const order = db.prepare(`SELECT id FROM orders WHERE order_ref = ?`).get(orderRef) as { id: number } | undefined;
        if (order) {
          if (event.type === 'payment_intent.succeeded') {
            db.prepare(
              `UPDATE payments SET status = 'paid', provider_tx_id = ?, reconciliation_status = 'reconciled', verified_by = 'stripe_webhook', verified_at = ?, updated_at = ? WHERE order_id = ?`
            ).run(obj?.id ?? '', now, now, order.id);
            db.prepare(`UPDATE orders SET payment_status = 'paid', order_status = 'confirmed', updated_at = ? WHERE id = ?`).run(
              now,
              order.id
            );
            syncCustomerRecordForOrder(order.id);
          } else if (event.type === 'payment_intent.payment_failed') {
            db.prepare(
              `UPDATE payments SET status = 'failed', failure_reason = ?, updated_at = ? WHERE order_id = ?`
            ).run(obj?.last_payment_error?.message ?? 'Payment failed at gateway', now, order.id);
            db.prepare(`UPDATE orders SET payment_status = 'failed', updated_at = ? WHERE id = ?`).run(now, order.id);
            syncCustomerRecordForOrder(order.id);
          }
        }
      }
      res.json({ received: true });
    } catch {
      res.status(400).json({ error: 'Malformed webhook payload.' });
    }
  });

  app.use(express.json({ limit: '2mb' }));

  // Prototype-pollution & malformed object key guard
  app.use((req, res, next) => {
    if (req.body && typeof req.body === 'object' && hasUnsafeObjectKeys(req.body)) {
      res.status(400).json({ error: 'Disallowed object property key detected in request body.' });
      return;
    }
    next();
  });

  // Safe static uploads route with path confinement
  app.get('/uploads/:filename', (req, res) => {
    const safeBase = path.basename(String(req.params.filename ?? ''));
    const resolved = path.resolve(UPLOAD_DIR, safeBase);
    if (!resolved.startsWith(UPLOAD_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).send('File not found');
      return;
    }
    res.sendFile(resolved);
  });

  // ==========================================
  // AUTHENTICATION ROUTES
  // ==========================================
  app.get('/api/auth/admin/status', (_req, res) => {
    const admin = db.prepare(`SELECT name, password_hash, password_source, must_change_password, mfa_enabled FROM admins WHERE id = 1`).get() as {
      name: string;
      password_hash: string | null;
      password_source: string;
      must_change_password: number;
      mfa_enabled: number;
    };
    const envConfigured = Boolean((process.env.ADMIN_INITIAL_PASSWORD ?? '').trim());
    const sessionSecretConfigured = Boolean((process.env.SESSION_SECRET ?? '').trim());
    const vercelRuntime = Boolean(process.env.VERCEL);
    res.json({
      adminName: 'AMINA MALIK',
      initialized: Boolean(admin?.password_hash),
      envConfigured,
      mustChangePassword: admin?.must_change_password === 1,
      mfaEnabled: admin?.mfa_enabled === 1,
      sessionSecretConfigured,
      vercelRuntime,
      ephemeralStorageWarning: Boolean(vercelRuntime && !(process.env.SQLITE_DB_PATH ?? '').trim()),
    });
  });

  app.post('/api/auth/admin/bootstrap', (req, res) => {
    const envInitial = (process.env.ADMIN_INITIAL_PASSWORD ?? '').trim();
    if (envInitial) {
      res.status(403).json({ error: 'Administrator password is already provisioned via environment configuration.' });
      return;
    }
    const admin = db.prepare(`SELECT password_hash FROM admins WHERE id = 1`).get() as { password_hash: string | null };
    if (admin?.password_hash) {
      res.status(409).json({ error: 'Administrator credential has already been claimed. Sign in instead.' });
      return;
    }
    const password = String(req.body?.password ?? '');
    if (password.length < 8) {
      res.status(400).json({ error: 'Administrator password must be at least 8 characters.' });
      return;
    }

    const { salt, hash } = scryptHashPassword(password);
    const now = new Date().toISOString();
    const ip = getClientIp(req);

    db.prepare(
      `UPDATE admins SET name = 'AMINA MALIK', password_salt = ?, password_hash = ?, must_change_password = 0, password_source = 'custom_changed', updated_at = ? WHERE id = 1`
    ).run(salt, hash, now);

    const token = createSessionToken('admin', 1, 'admin', ip, String(req.headers['user-agent'] ?? ''));
    logAudit('AMINA MALIK', 'admin.bootstrap_claimed', 'admin', 1, {}, ip);
    res.status(201).json({
      token,
      admin: { name: 'AMINA MALIK', role: 'admin', mustChangePassword: false },
    });
  });

  app.post('/api/auth/admin/login', (req, res) => {
    const ip = getClientIp(req);
    const rate = checkRateLimit('admin:amina_malik', ip, 5, 15);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      res.status(429).json({
        error: `Too many failed login attempts. Try again in ${Math.ceil(rate.retryAfterSeconds / 60)} minute(s).`,
      });
      return;
    }

    const password = String(req.body?.password ?? '');
    const admin = db.prepare(`SELECT * FROM admins WHERE id = 1`).get() as {
      id: number;
      name: string;
      email: string;
      password_salt: string | null;
      password_hash: string | null;
      must_change_password: number;
      mfa_enabled: number;
    };

    if (!admin.password_salt || !admin.password_hash) {
      res.status(400).json({ error: 'Administrator password has not been set up yet.' });
      return;
    }

    const valid = verifyScryptPassword(password, admin.password_salt, admin.password_hash);
    if (!valid) {
      recordLoginAttempt('admin:amina_malik', ip, false);
      logAudit('security', 'admin.login_failed', 'admin', 1, {}, ip);
      res.status(401).json({ error: 'Invalid administrator credentials.' });
      return;
    }

    recordLoginAttempt('admin:amina_malik', ip, true);

    if (admin.mfa_enabled === 1) {
      const challengeToken = createSessionToken(
        'admin_mfa_pending',
        1,
        'mfa_pending',
        ip,
        String(req.headers['user-agent'] ?? ''),
        5 * 60 * 1000
      );
      logAudit('AMINA MALIK', 'admin.mfa_challenge_issued', 'admin', 1, {}, ip);
      res.json({
        mfaRequired: true,
        challengeToken,
        adminName: 'AMINA MALIK',
      });
      return;
    }

    const token = createSessionToken('admin', 1, 'admin', ip, String(req.headers['user-agent'] ?? ''));
    logAudit('AMINA MALIK', 'admin.login_success', 'admin', 1, {}, ip);

    res.json({
      token,
      admin: {
        name: 'AMINA MALIK',
        email: admin.email,
        role: 'admin',
        mustChangePassword: admin.must_change_password === 1,
      },
    });
  });

  app.post('/api/auth/admin/verify-mfa', (req, res) => {
    const ip = getClientIp(req);
    const rate = checkRateLimit('admin_mfa:amina_malik', ip, 5, 15);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      res.status(429).json({
        error: `Too many failed verification attempts. Try again in ${Math.ceil(rate.retryAfterSeconds / 60)} minute(s).`,
      });
      return;
    }

    const session = resolveBearerSession(req, true);
    if (!session || session.subjectType !== 'admin_mfa_pending' || session.role !== 'mfa_pending') {
      res.status(401).json({ error: 'Valid MFA challenge session is required.' });
      return;
    }

    const code = String(req.body?.code ?? '').trim();
    const admin = db.prepare(`SELECT email, must_change_password, mfa_secret, mfa_backup_hashes_json FROM admins WHERE id = 1`).get() as {
      email: string;
      must_change_password: number;
      mfa_secret: string;
      mfa_backup_hashes_json: string;
    };

    let verified = verifyTotpCode(admin.mfa_secret, code);
    let usedBackupCode = false;

    if (!verified && code) {
      try {
        const storedHashes = JSON.parse(admin.mfa_backup_hashes_json || '[]') as Array<{ salt: string; hash: string }>;
        const normalizedBackup = code.toUpperCase();
        const matchIdx = storedHashes.findIndex((entry) => verifyScryptPassword(normalizedBackup, entry.salt, entry.hash));
        if (matchIdx >= 0) {
          verified = true;
          usedBackupCode = true;
          storedHashes.splice(matchIdx, 1);
          db.prepare(`UPDATE admins SET mfa_backup_hashes_json = ?, updated_at = ? WHERE id = 1`).run(
            JSON.stringify(storedHashes),
            new Date().toISOString()
          );
        }
      } catch {
        verified = false;
      }
    }

    if (!verified) {
      recordLoginAttempt('admin_mfa:amina_malik', ip, false);
      logAudit('security', 'admin.mfa_failed', 'admin', 1, {}, ip);
      res.status(401).json({ error: 'Invalid authenticator or recovery code.' });
      return;
    }

    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(hashToken(authHeader.slice(7).trim()));
    }

    recordLoginAttempt('admin_mfa:amina_malik', ip, true);
    const token = createSessionToken('admin', 1, 'admin', ip, String(req.headers['user-agent'] ?? ''));
    logAudit('AMINA MALIK', 'admin.mfa_verified', 'admin', 1, { usedBackupCode }, ip);

    res.json({
      token,
      admin: {
        name: 'AMINA MALIK',
        email: admin.email,
        role: 'admin',
        mustChangePassword: admin.must_change_password === 1,
      },
    });
  });

  app.post('/api/auth/admin/change-password', (req, res) => {
    const session = resolveBearerSession(req);
    if (!session || session.role !== 'admin') {
      res.status(401).json({ error: 'Administrator session required.' });
      return;
    }
    const currentPassword = String(req.body?.currentPassword ?? '');
    const newPassword = String(req.body?.newPassword ?? '');
    if (newPassword.length < 8) {
      res.status(400).json({ error: 'New password must be at least 8 characters.' });
      return;
    }
    if (newPassword === currentPassword) {
      res.status(400).json({ error: 'New password must differ from current password.' });
      return;
    }
    const admin = db.prepare(`SELECT password_salt, password_hash FROM admins WHERE id = 1`).get() as {
      password_salt: string;
      password_hash: string;
    };
    if (!verifyScryptPassword(currentPassword, admin.password_salt, admin.password_hash)) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }
    const { salt, hash } = scryptHashPassword(newPassword);
    db.prepare(
      `UPDATE admins SET password_salt = ?, password_hash = ?, must_change_password = 0, password_source = 'custom_changed', updated_at = ? WHERE id = 1`
    ).run(salt, hash, new Date().toISOString());
    logAudit('AMINA MALIK', 'admin.password_changed', 'admin', 1, {}, getClientIp(req));
    res.json({ changed: true, mustChangePassword: false });
  });

  app.post('/api/auth/admin/logout', (req, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(hashToken(authHeader.slice(7).trim()));
    }
    res.json({ loggedOut: true });
  });

  // Public administrator registration is explicitly disabled
  app.post('/api/auth/admin/register', (_req, res) => {
    res.status(403).json({ error: 'Public administrator registration is disabled. AMINA MALIK is the sole administrator.' });
  });

  // Customer Authentication (Strict customer role only)
  app.post('/api/auth/customer/register', (req, res) => {
    const name = String(req.body?.name ?? '').trim();
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const phone = String(req.body?.phone ?? '').trim();
    const password = String(req.body?.password ?? '');
    const defaultAddress = String(req.body?.defaultAddress ?? '').trim();
    const defaultCity = String(req.body?.defaultCity ?? '').trim();

    if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || phone.length < 7 || password.length < 8) {
      res.status(400).json({ error: 'Provide valid name, email, phone number, and password (min 8 chars).' });
      return;
    }

    const existing = db.prepare(`SELECT id FROM customers WHERE email = ?`).get(email);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const { salt, hash } = scryptHashPassword(password);
    const now = new Date().toISOString();
    const r = db
      .prepare(
        `INSERT INTO customers (name, email, phone, password_salt, password_hash, default_address, default_city, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(name, email, phone, salt, hash, defaultAddress, defaultCity, now, now);
    const customerId = Number(r.lastInsertRowid);
    const token = createSessionToken('customer', customerId, 'customer', getClientIp(req), String(req.headers['user-agent'] ?? ''));
    res.status(201).json({
      token,
      user: { id: customerId, name, email, phone, role: 'customer', defaultAddress, defaultCity },
    });
  });

  app.post('/api/auth/customer/login', (req, res) => {
    const ip = getClientIp(req);
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const rate = checkRateLimit(`customer:${email}`, ip, 8, 15);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      res.status(429).json({ error: 'Too many login attempts. Please wait and try again.' });
      return;
    }

    const customer = db.prepare(`SELECT * FROM customers WHERE email = ?`).get(email) as
      | {
          id: number;
          name: string;
          email: string;
          phone: string;
          password_salt: string | null;
          password_hash: string | null;
          default_address: string;
          default_city: string;
        }
      | undefined;
    if (!customer || !customer.password_salt || !customer.password_hash || !verifyScryptPassword(password, customer.password_salt, customer.password_hash)) {
      recordLoginAttempt(`customer:${email}`, ip, false);
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    recordLoginAttempt(`customer:${email}`, ip, true);
    const token = createSessionToken('customer', customer.id, 'customer', ip, String(req.headers['user-agent'] ?? ''));
    res.json({
      token,
      user: {
        id: customer.id,
        name: customer.name,
        email: customer.email,
        phone: customer.phone,
        role: 'customer',
        defaultAddress: customer.default_address,
        defaultCity: customer.default_city,
      },
    });
  });

  app.post('/api/auth/customer/logout', (req, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(hashToken(authHeader.slice(7).trim()));
    }
    res.json({ loggedOut: true });
  });

  app.get('/api/auth/me', (req, res) => {
    const session = resolveBearerSession(req);
    if (!session) {
      res.status(401).json({ error: 'Not authenticated.' });
      return;
    }
    res.json({ user: session });
  });

  // ==========================================
  // PUBLIC STOREFRONT & CATALOGUE (READ-ONLY)
  // ==========================================
  app.get('/api/storefront/init', (_req, res) => {
    const config = getStoreConfig();
    const categories = db.prepare(`SELECT id, name, slug, description FROM categories ORDER BY display_order ASC, id ASC`).all();
    const products = db
      .prepare(
        `SELECT p.id, p.sku, p.name, p.slug, p.description, p.category_id, p.design_id,
                p.price_cents, p.compare_at_price_cents, p.discount_percent,
                p.stock_qty, p.is_available, p.is_published, p.is_featured, p.display_order,
                p.image_url, p.variants_json,
                p.materials, p.dimensions, p.colors_json, p.sizes_json, p.care_instructions,
                p.availability_type, p.preparation_time, p.gallery_json,
                c.name AS category_name, d.name AS design_name
         FROM products p
         LEFT JOIN categories c ON c.id = p.category_id
         LEFT JOIN product_designs d ON d.id = p.design_id
         WHERE p.is_published = 1
         ORDER BY p.display_order ASC, p.id DESC`
      )
      .all();
    const integrations = getIntegrationStatus();
    res.json({ config, categories, products, gatewayConfigured: integrations.stripeConfigured });
  });

  app.get('/api/products', (req, res) => {
    const categoryId = req.query.categoryId ? Number(req.query.categoryId) : null;
    const search = String(req.query.search ?? '').trim().toLowerCase();
    let sql = `SELECT p.id, p.sku, p.name, p.slug, p.description, p.category_id, p.design_id,
                      p.price_cents, p.compare_at_price_cents, p.discount_percent,
                      p.stock_qty, p.is_available, p.is_published, p.is_featured, p.display_order,
                      p.image_url, p.variants_json,
                      p.materials, p.dimensions, p.colors_json, p.sizes_json, p.care_instructions,
                      p.availability_type, p.preparation_time, p.gallery_json,
                      c.name AS category_name, d.name AS design_name
               FROM products p
               LEFT JOIN categories c ON c.id = p.category_id
               LEFT JOIN product_designs d ON d.id = p.design_id
               WHERE p.is_published = 1`;
    const params: (string | number)[] = [];
    if (categoryId) {
      sql += ` AND p.category_id = ?`;
      params.push(categoryId);
    }
    if (search) {
      sql += ` AND (LOWER(p.name) LIKE ? OR LOWER(p.description) LIKE ? OR LOWER(p.sku) LIKE ? OR LOWER(p.materials) LIKE ?)`;
      const pat = `%${search}%`;
      params.push(pat, pat, pat, pat);
    }
    sql += ` ORDER BY p.display_order ASC, p.id DESC`;
    res.json({ products: db.prepare(sql).all(...params) });
  });

  // ==========================================
  // SHOPPING CART (SESSION-ISOLATED, NEVER IP-MERGED)
  // ==========================================
  function ensureCartSession(req: Request): string {
    const headerCartId = String(req.headers['x-cart-session'] ?? '').trim();
    const session = resolveBearerSession(req);
    const customerId = session?.role === 'customer' ? session.subjectId : null;
    const now = new Date().toISOString();
    const expires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    if (headerCartId && /^[a-zA-Z0-9_-]{12,64}$/.test(headerCartId)) {
      const existing = db.prepare(`SELECT id FROM carts WHERE id = ?`).get(headerCartId) as { id: string } | undefined;
      if (existing) {
        db.prepare(`UPDATE carts SET updated_at = ?, expires_at = ?, customer_id = COALESCE(?, customer_id) WHERE id = ?`).run(
          now,
          expires,
          customerId,
          headerCartId
        );
        return headerCartId;
      }
    }

    const newCartId = `cart_${crypto.randomUUID().replace(/-/g, '')}`;
    db.prepare(`INSERT INTO carts (id, customer_id, ip_address, created_at, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`).run(
      newCartId,
      customerId,
      getClientIp(req),
      now,
      now,
      expires
    );
    return newCartId;
  }

  function getCartPayload(cartId: string) {
    const items = db
      .prepare(
        `SELECT ci.id, ci.product_id, ci.variant_label, ci.quantity,
                p.name, p.sku, p.price_cents, p.image_url, p.stock_qty, p.is_available, p.is_published, p.availability_type
         FROM cart_items ci
         JOIN products p ON p.id = ci.product_id
         WHERE ci.cart_id = ?
         ORDER BY ci.id ASC`
      )
      .all(cartId) as Array<Record<string, unknown>>;
    const subtotalCents = items.reduce((acc, i) => acc + Number(i.price_cents) * Number(i.quantity), 0);
    const config = getStoreConfig();
    const deliveryFee = Number(config.delivery_fee_cents ?? '1200');
    const freeThreshold = Number(config.free_shipping_threshold_cents ?? '15000');
    const deliveryCents = items.length === 0 || (freeThreshold > 0 && subtotalCents >= freeThreshold) ? 0 : deliveryFee;
    return {
      cartId,
      items,
      itemCount: items.reduce((acc, i) => acc + Number(i.quantity), 0),
      subtotalCents,
      deliveryCents,
      totalCents: subtotalCents + deliveryCents,
    };
  }

  app.post('/api/cart/session', (req, res) => {
    const cartId = ensureCartSession(req);
    res.json(getCartPayload(cartId));
  });

  app.get('/api/cart', (req, res) => {
    const cartId = ensureCartSession(req);
    res.json(getCartPayload(cartId));
  });

  app.post('/api/cart/items', (req, res) => {
    const cartId = ensureCartSession(req);
    const productId = Number(req.body?.productId);
    const variantLabel = String(req.body?.variantLabel ?? 'Standard').trim() || 'Standard';
    const quantity = Math.max(1, Math.min(50, Math.floor(Number(req.body?.quantity ?? 1))));

    const product = db
      .prepare(`SELECT id, name, stock_qty, is_available, is_published, availability_type FROM products WHERE id = ?`)
      .get(productId) as
      | { id: number; name: string; stock_qty: number; is_available: number; is_published: number; availability_type: string }
      | undefined;

    if (!product || !product.is_published || !product.is_available) {
      res.status(404).json({ error: 'Product is not available for purchase.' });
      return;
    }

    const existing = db
      .prepare(`SELECT id, quantity FROM cart_items WHERE cart_id = ? AND product_id = ? AND variant_label = ?`)
      .get(cartId, productId, variantLabel) as { id: number; quantity: number } | undefined;

    const targetQty = (existing?.quantity ?? 0) + quantity;
    const allowNegative = getStoreConfig().allow_negative_stock === 'true';
    const isMadeToOrder = product.availability_type === 'made_to_order' || product.availability_type === 'customizable';
    if (!allowNegative && !isMadeToOrder && targetQty > product.stock_qty) {
      res.status(400).json({ error: `Only ${product.stock_qty} unit(s) of "${product.name}" available.` });
      return;
    }
    if (isMadeToOrder && targetQty > 50) {
      res.status(400).json({ error: 'Maximum 50 custom/made-to-order pieces per line item.' });
      return;
    }

    const now = new Date().toISOString();
    if (existing) {
      db.prepare(`UPDATE cart_items SET quantity = ?, updated_at = ? WHERE id = ?`).run(targetQty, now, existing.id);
    } else {
      db.prepare(
        `INSERT INTO cart_items (cart_id, product_id, variant_label, quantity, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(cartId, productId, variantLabel, targetQty, now, now);
    }

    res.json(getCartPayload(cartId));
  });

  app.patch('/api/cart/items/:itemId', (req, res) => {
    const cartId = ensureCartSession(req);
    const itemId = Number(req.params.itemId);
    const quantity = Math.min(50, Math.floor(Number(req.body?.quantity ?? 1)));

    const item = db
      .prepare(
        `SELECT ci.id, ci.product_id, p.name, p.stock_qty, p.availability_type
         FROM cart_items ci JOIN products p ON p.id = ci.product_id
         WHERE ci.id = ? AND ci.cart_id = ?`
      )
      .get(itemId, cartId) as { id: number; product_id: number; name: string; stock_qty: number; availability_type: string } | undefined;

    if (!item) {
      res.status(404).json({ error: 'Cart item not found.' });
      return;
    }

    if (quantity <= 0) {
      db.prepare(`DELETE FROM cart_items WHERE id = ? AND cart_id = ?`).run(itemId, cartId);
    } else {
      const allowNegative = getStoreConfig().allow_negative_stock === 'true';
      const isMadeToOrder = item.availability_type === 'made_to_order' || item.availability_type === 'customizable';
      if (!allowNegative && !isMadeToOrder && quantity > item.stock_qty) {
        res.status(400).json({ error: `Only ${item.stock_qty} unit(s) of "${item.name}" available.` });
        return;
      }
      db.prepare(`UPDATE cart_items SET quantity = ?, updated_at = ? WHERE id = ? AND cart_id = ?`).run(
        quantity,
        new Date().toISOString(),
        itemId,
        cartId
      );
    }
    res.json(getCartPayload(cartId));
  });

  app.delete('/api/cart/items/:itemId', (req, res) => {
    const cartId = ensureCartSession(req);
    const itemId = Number(req.params.itemId);
    // Deletes ONLY from this customer's cart_items — never affects products table!
    db.prepare(`DELETE FROM cart_items WHERE id = ? AND cart_id = ?`).run(itemId, cartId);
    res.json(getCartPayload(cartId));
  });

  // ==========================================
  // CONSOLIDATED ORDER CHECKOUT (1 CART -> 1 ORDER)
  // ==========================================
  app.post('/api/checkout', async (req, res) => {
    if (!checkEndpointRateLimit('checkout', getClientIp(req), 25, 10 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many checkout attempts. Please wait a moment and try again.' });
      return;
    }
    const cartId = ensureCartSession(req);
    const session = resolveBearerSession(req);
    const customerId = session?.role === 'customer' ? session.subjectId : null;

    const validation = validateCheckoutPayload(req.body ?? {});
    if (!validation.valid || !validation.normalized) {
      res.status(400).json({ error: validation.errors[0], errors: validation.errors });
      return;
    }

    if (validation.normalized.paymentMethod === 'card' && !getIntegrationStatus().stripeConfigured) {
      res.status(503).json({
        error:
          'Online card gateway is awaiting STRIPE_SECRET_KEY configuration. Select Cash on Delivery or configure payment gateway credentials.',
      });
      return;
    }

    try {
      const result = placeConsolidatedOrder({
        cartId,
        customerId,
        checkout: validation.normalized,
        ipAddress: getClientIp(req),
      });

      if (!result.deduplicated && validation.normalized.customerEmail) {
        void dispatchEmailNotification({
          recipient: validation.normalized.customerEmail,
          subject: `Order Confirmed: ${result.order.order_ref}`,
          body: `Hello ${validation.normalized.customerName},\n\nThank you for shopping with Maison Apex.\nOrder Reference: ${result.order.order_ref}\nItems: ${result.items.length}\nTotal: $${(Number(result.order.total_cents) / 100).toFixed(2)}\nPayment Status: ${result.order.payment_status}\n\nMaison Apex`,
          eventType: 'order_confirmation',
        });
      }

      res.status(result.deduplicated ? 200 : 201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Checkout failed.' });
    }
  });

  app.post('/api/payments/gateway/confirm', async (req, res) => {
    const orderRef = String(req.body?.orderRef ?? '').trim();
    const paymentIntentId = String(req.body?.paymentIntentId ?? '').trim();
    if (!orderRef || !paymentIntentId) {
      res.status(400).json({ error: 'Order reference and paymentIntentId are required.' });
      return;
    }
    const verification = await verifyStripePaymentIntent(paymentIntentId);
    if (!verification.configured) {
      res.status(503).json({ error: verification.error, configured: false });
      return;
    }
    if (!verification.verified) {
      res.status(402).json({ error: `Payment not verified (${verification.status ?? verification.error}).` });
      return;
    }

    const order = db.prepare(`SELECT id FROM orders WHERE order_ref = ?`).get(orderRef) as { id: number } | undefined;
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE payments SET status = 'paid', provider_tx_id = ?, reconciliation_status = 'reconciled', verified_by = 'stripe_api', verified_at = ?, updated_at = ? WHERE order_id = ?`
    ).run(paymentIntentId, now, now, order.id);
    db.prepare(`UPDATE orders SET payment_status = 'paid', order_status = 'confirmed', updated_at = ? WHERE id = ?`).run(
      now,
      order.id
    );
    syncCustomerRecordForOrder(order.id);
    res.json({ verified: true, orderRef });
  });

  // ==========================================
  // CUSTOMER ORDER LOOKUP, OWN RECORDS & SUPPORT TICKETS
  // ==========================================
  app.post('/api/orders/lookup', (req, res) => {
    if (!checkEndpointRateLimit('order_lookup', getClientIp(req), 20, 10 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many order lookup attempts. Please wait a moment.' });
      return;
    }
    const orderRef = String(req.body?.orderRef ?? '').trim().toUpperCase();
    const contact = String(req.body?.contact ?? '').trim().toLowerCase();
    if (!orderRef || !contact) {
      res.status(400).json({ error: 'Order reference and phone or email are required.' });
      return;
    }
    const order = db.prepare(`SELECT * FROM orders WHERE UPPER(order_ref) = ?`).get(orderRef) as
      | Record<string, unknown>
      | undefined;
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    const phoneNorm = String(order.customer_phone).replace(/\D/g, '');
    const contactDigits = contact.replace(/\D/g, '');
    const emailMatch = String(order.customer_email ?? '').toLowerCase() === contact;
    const phoneMatch = contactDigits.length >= 6 && phoneNorm.endsWith(contactDigits.slice(-7));
    if (!emailMatch && !phoneMatch) {
      res.status(403).json({ error: 'Verification failed. Phone or email does not match order record.' });
      return;
    }

    const items = db.prepare(`SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC`).all(Number(order.id));
    const payment = db.prepare(`SELECT payment_ref, method, status, amount_cents, created_at FROM payments WHERE order_id = ?`).get(
      Number(order.id)
    );
    res.json({ order, items, payment });
  });

  app.get('/api/customer/orders', (req, res) => {
    const session = resolveBearerSession(req);
    if (!session || session.role !== 'customer') {
      res.status(401).json({ error: 'Customer sign-in required.' });
      return;
    }
    const orders = db
      .prepare(`SELECT * FROM orders WHERE customer_id = ? ORDER BY id DESC`)
      .all(session.subjectId) as Array<Record<string, unknown>>;
    const itemsStmt = db.prepare(`SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC`);
    res.json({
      orders: orders.map((o) => ({ ...o, items: itemsStmt.all(Number(o.id)) })),
    });
  });

  app.get('/api/customer/records/export', (req, res) => {
    const session = resolveBearerSession(req);
    if (!session || session.role !== 'customer') {
      res.status(401).json({ error: 'Customer sign-in required.' });
      return;
    }
    const rows = db
      .prepare(`SELECT * FROM customer_records WHERE customer_id = ? ORDER BY order_date DESC`)
      .all(session.subjectId) as Array<Record<string, unknown>>;
    const headers = [
      'Order Reference',
      'Order Date',
      'Delivery Address',
      'City',
      'Products',
      'Quantities',
      'Final Amount ($)',
      'Payment Method',
      'Payment Status',
      'Order Status',
    ];
    const csv = buildCsv(
      headers,
      rows.map((r) => [
        r.order_ref,
        r.order_date,
        r.delivery_address,
        r.city,
        r.products_summary,
        r.quantities_summary,
        (Number(r.final_amount_cents) / 100).toFixed(2),
        r.payment_method,
        r.payment_status,
        r.order_status,
      ])
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="my-maison-apex-orders.csv"');
    res.send(csv);
  });

  // Public & authenticated file upload (Admin for product/design/doc; Customer for complaint attachment)
  app.post('/api/uploads', upload.single('file'), (req, res) => {
    if (!checkEndpointRateLimit('uploads', getClientIp(req), 20, 10 * 60 * 1000)) {
      if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      res.status(429).json({ error: 'Upload rate limit exceeded. Please try again later.' });
      return;
    }
    const session = resolveBearerSession(req);
    const category = String(req.body?.category ?? 'complaint_attachment');
    if (['product_image', 'product_design', 'document'].includes(category) && session?.role !== 'admin') {
      if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      res.status(403).json({ error: 'Only AMINA MALIK can upload store product images or documents.' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'No valid file uploaded.' });
      return;
    }

    const check = validateUploadFile(req.file.mimetype, req.file.originalname, req.file.size);
    if (!check.valid) {
      if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      res.status(400).json({ error: check.error });
      return;
    }

    const fileBuffer = fs.readFileSync(req.file.path);
    const magicCheck = verifyUploadMagicBytes(fileBuffer, req.file.originalname);
    if (!magicCheck.valid) {
      if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      logAudit('security', 'upload.magic_byte_rejected', 'file', req.file.originalname, { error: magicCheck.error }, getClientIp(req));
      res.status(400).json({ error: magicCheck.error });
      return;
    }

    const validCat = ['product_image', 'product_design', 'document', 'complaint_attachment', 'temp_upload'].includes(category)
      ? category
      : 'complaint_attachment';
    const url = `/uploads/${req.file.filename}`;
    const now = new Date().toISOString();
    const r = db
      .prepare(
        `INSERT INTO files (filename, original_name, mime_type, size_bytes, category, url, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        req.file.filename,
        req.file.originalname,
        req.file.mimetype,
        req.file.size,
        validCat,
        url,
        session?.name ?? 'customer_guest',
        now
      );

    res.status(201).json({
      file: {
        id: Number(r.lastInsertRowid),
        url,
        originalName: req.file.originalname,
        sizeBytes: req.file.size,
        category: validCat,
      },
    });
  });

  // Support & Complaints Ticketing
  app.post('/api/tickets', async (req, res) => {
    if (!checkEndpointRateLimit('tickets', getClientIp(req), 15, 10 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many ticket submissions. Please wait a few minutes.' });
      return;
    }
    const session = resolveBearerSession(req);
    const customerId = session?.role === 'customer' ? session.subjectId : null;
    const type = req.body?.type === 'complaint' ? 'complaint' : 'support';
    const customerName = String(req.body?.customerName ?? '').trim();
    const customerEmail = String(req.body?.customerEmail ?? '').trim();
    const customerPhone = String(req.body?.customerPhone ?? '').trim();
    const orderRef = String(req.body?.orderRef ?? '').trim().toUpperCase();
    const category = String(req.body?.category ?? 'General Inquiry').trim();
    const priority = ['low', 'medium', 'high', 'urgent'].includes(String(req.body?.priority))
      ? String(req.body.priority)
      : 'medium';
    const subject = String(req.body?.subject ?? '').trim();
    const description = String(req.body?.description ?? '').trim();
    const attachmentUrl = String(req.body?.attachmentUrl ?? '').trim();

    if (customerName.length < 2 || customerPhone.length < 7 || subject.length < 3 || description.length < 8) {
      res.status(400).json({ error: 'Name, phone, subject, and detailed description are required.' });
      return;
    }

    const ticketRef = generateReference('TKT');
    const now = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      const r = db
        .prepare(
          `INSERT INTO tickets (
            ticket_ref, type, customer_id, customer_name, customer_email, customer_phone,
            order_ref, category, priority, subject, description, attachment_url, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`
        )
        .run(
          ticketRef,
          type,
          customerId,
          customerName,
          customerEmail,
          customerPhone,
          orderRef,
          category,
          priority,
          subject,
          description,
          attachmentUrl,
          now,
          now
        );
      const ticketId = Number(r.lastInsertRowid);
      db.prepare(
        `INSERT INTO ticket_messages (ticket_id, sender_role, sender_name, message, created_at) VALUES (?, 'customer', ?, ?, ?)`
      ).run(ticketId, customerName, description, now);
      db.prepare(
        `INSERT INTO notifications (channel, recipient, subject, body, event_type, delivery_status, created_at)
         VALUES ('system', 'AMINA MALIK', ?, ?, 'new_ticket', 'recorded', ?)`
      ).run(`New ${type.toUpperCase()} ${ticketRef}: ${subject}`, `${customerName} (${customerPhone}): ${description}`, now);
      db.exec('COMMIT');

      if (customerEmail) {
        void dispatchEmailNotification({
          recipient: customerEmail,
          subject: `Support Ticket Received: ${ticketRef}`,
          body: `Hello ${customerName},\n\nWe received your ${type} (${ticketRef}) regarding "${subject}". AMINA MALIK's support team will respond shortly.\n\nMaison Apex`,
          eventType: 'ticket_created',
        });
      }

      res.status(201).json({
        ticket: db.prepare(`SELECT * FROM tickets WHERE id = ?`).get(ticketId),
      });
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: 'Failed to submit ticket.' });
    }
  });

  app.get('/api/tickets/mine', (req, res) => {
    const session = resolveBearerSession(req);
    if (!session || session.role !== 'customer') {
      res.status(401).json({ error: 'Customer sign-in required.' });
      return;
    }
    const tickets = db.prepare(`SELECT * FROM tickets WHERE customer_id = ? ORDER BY id DESC`).all(session.subjectId) as Array<
      Record<string, unknown>
    >;
    const msgStmt = db.prepare(`SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY id ASC`);
    res.json({ tickets: tickets.map((t) => ({ ...t, messages: msgStmt.all(Number(t.id)) })) });
  });

  app.post('/api/tickets/lookup', (req, res) => {
    if (!checkEndpointRateLimit('ticket_lookup', getClientIp(req), 20, 10 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many ticket lookup attempts. Please wait a moment.' });
      return;
    }
    const ticketRef = String(req.body?.ticketRef ?? '').trim().toUpperCase();
    const contact = String(req.body?.contact ?? '').trim().toLowerCase();
    const ticket = db.prepare(`SELECT * FROM tickets WHERE UPPER(ticket_ref) = ?`).get(ticketRef) as
      | Record<string, unknown>
      | undefined;
    if (!ticket) {
      res.status(404).json({ error: 'Ticket not found.' });
      return;
    }
    const phoneNorm = String(ticket.customer_phone).replace(/\D/g, '');
    const contactDigits = contact.replace(/\D/g, '');
    const emailMatch = String(ticket.customer_email ?? '').toLowerCase() === contact;
    const phoneMatch = contactDigits.length >= 6 && phoneNorm.endsWith(contactDigits.slice(-7));
    if (!emailMatch && !phoneMatch) {
      res.status(403).json({ error: 'Contact verification failed for this ticket.' });
      return;
    }
    const messages = db.prepare(`SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY id ASC`).all(Number(ticket.id));
    res.json({ ticket, messages });
  });

  // ==========================================
  // AMINA MALIK SINGLE-ADMIN ROUTES
  // ==========================================
  app.use('/api/admin', createAdminRouter(requireAdmin, UPLOAD_DIR));

  // SEO Crawling & Sitemap Endpoints
  app.get('/robots.txt', (req, res) => {
    const baseUrl =
      (process.env.APP_URL ?? '').trim() ||
      `${req.protocol}://${req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000'}`;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(
      [
        'User-agent: *',
        'Allow: /',
        'Disallow: /api/',
        'Disallow: /uploads/',
        'Disallow: /admin',
        `Sitemap: ${baseUrl.replace(/\/+$/, '')}/sitemap.xml`,
        '',
      ].join('\n')
    );
  });

  app.get('/sitemap.xml', (req, res) => {
    const baseUrl = (
      (process.env.APP_URL ?? '').trim() ||
      `${req.protocol}://${req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000'}`
    ).replace(/\/+$/, '');
    const products = db
      .prepare(`SELECT slug, updated_at FROM products WHERE is_published = 1 ORDER BY display_order ASC`)
      .all() as Array<{ slug: string; updated_at: string }>;

    const urls = [
      { loc: `${baseUrl}/`, lastmod: new Date().toISOString().slice(0, 10), priority: '1.0' },
      ...products.map((p) => ({
        loc: `${baseUrl}/?product=${encodeURIComponent(p.slug)}`,
        lastmod: String(p.updated_at || new Date().toISOString()).slice(0, 10),
        priority: '0.8',
      })),
    ];

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...urls.map(
        (u) =>
          `  <url><loc>${u.loc}</loc><lastmod>${u.lastmod}</lastmod><changefreq>weekly</changefreq><priority>${u.priority}</priority></url>`
      ),
      '</urlset>',
    ].join('\n');

    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.send(xml);
  });

  // Vite or production static serving (skipped when invoked as a Vercel /api serverless handler)
  if (attachVite) {
    if (process.env.NODE_ENV !== 'production') {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(process.cwd(), 'dist');
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  return app;
}

if (!process.env.VERCEL) {
  createExpressApp({ attachVite: true })
    .then((app) => {
      app.listen(PORT, '0.0.0.0', () => {
        console.log(`Maison Apex server listening on http://localhost:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}
