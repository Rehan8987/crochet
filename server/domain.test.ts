import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCsv,
  buildOtpAuthUri,
  calculateOrderTotals,
  computeAdminEnvDigest,
  computeAlertLevel,
  escapeCsvCell,
  generateRecoveryCodes,
  generateTotpCode,
  generateTotpSecret,
  hasUnsafeObjectKeys,
  isAllowedOriginHost,
  scryptHashPassword,
  shouldEmitInventoryAlert,
  shouldProvisionAdminFromEnv,
  signSessionToken,
  validateCheckoutPayload,
  validateUploadFile,
  verifyScryptPassword,
  verifySignedSessionToken,
  verifyTotpCode,
  verifyUploadMagicBytes,
} from './domain';

test('calculateOrderTotals consolidates multiple line items and applies free shipping threshold', () => {
  const belowThreshold = calculateOrderTotals(
    [
      { unitPriceCents: 10000, quantity: 2 }, // $200.00
      { unitPriceCents: 2000, quantity: 1 }, // $20.00
    ],
    1800,
    25000,
    0
  );
  assert.equal(belowThreshold.subtotalCents, 22000);
  assert.equal(belowThreshold.deliveryCents, 1800);
  assert.equal(belowThreshold.totalCents, 23800);

  const aboveThreshold = calculateOrderTotals(
    [
      { unitPriceCents: 11800, quantity: 2 },
      { unitPriceCents: 9800, quantity: 1 },
    ],
    1800,
    25000,
    500
  );
  assert.equal(aboveThreshold.subtotalCents, 33400);
  assert.equal(aboveThreshold.deliveryCents, 0);
  assert.equal(aboveThreshold.discountCents, 500);
  assert.equal(aboveThreshold.totalCents, 32900);
});

test('computeAlertLevel distinguishes normal, low_stock, critical, and out_of_stock', () => {
  assert.equal(computeAlertLevel(15, 10), 'normal');
  assert.equal(computeAlertLevel(8, 10), 'low_stock');
  assert.equal(computeAlertLevel(10, 10), 'low_stock');
  assert.equal(computeAlertLevel(4, 10), 'critical');
  assert.equal(computeAlertLevel(0, 10), 'out_of_stock');
});

test('shouldEmitInventoryAlert prevents duplicate notifications on unchanged state', () => {
  const now = Date.now();
  assert.equal(
    shouldEmitInventoryAlert({
      previousLevel: null,
      nextLevel: 'low_stock',
      lastAlertTimestampMs: null,
      lastAlertAcknowledged: false,
      nowMs: now,
    }),
    true
  );

  // Same unchanged level within 1 hour should NOT duplicate alert
  assert.equal(
    shouldEmitInventoryAlert({
      previousLevel: 'low_stock',
      nextLevel: 'low_stock',
      lastAlertTimestampMs: now - 60_000,
      lastAlertAcknowledged: false,
      nowMs: now,
    }),
    false
  );

  // Escalation from low_stock to critical MUST emit alert
  assert.equal(
    shouldEmitInventoryAlert({
      previousLevel: 'low_stock',
      nextLevel: 'critical',
      lastAlertTimestampMs: now - 60_000,
      lastAlertAcknowledged: true,
      nowMs: now,
    }),
    true
  );
});

test('scrypt password hashing and timing-safe verification work accurately', () => {
  const { salt, hash } = scryptHashPassword('OwnerSecret#2026');
  assert.equal(verifyScryptPassword('OwnerSecret#2026', salt, hash), true);
  assert.equal(verifyScryptPassword('WrongPassword', salt, hash), false);
});

test('signed session tokens reject tampering', () => {
  const secret = 'test-secret-key';
  const token = signSessionToken('admin:1:abc', secret);
  assert.equal(verifySignedSessionToken(token, secret), 'admin:1:abc');
  assert.equal(verifySignedSessionToken(`${token}0`, secret), null);
  assert.equal(verifySignedSessionToken('admin:2:abc.deadbeef', secret), null);
});

test('escapeCsvCell neutralizes spreadsheet formula injection and builds valid CSV', () => {
  assert.equal(escapeCsvCell('=CMD()'), "'=CMD()");
  assert.equal(escapeCsvCell('+1-415-555-0100'), "'+1-415-555-0100");
  const csv = buildCsv(['Order Ref', 'Customer'], [['ORD-1', 'Nadia, Vance']]);
  assert.ok(csv.startsWith('\uFEFFOrder Ref,Customer'));
  assert.ok(csv.includes('"Nadia, Vance"'));
});

test('validateCheckoutPayload enforces required customer fields', () => {
  const bad = validateCheckoutPayload({ customerName: 'A', customerPhone: '12' });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.length >= 3);

  const good = validateCheckoutPayload({
    customerName: 'Nadia Vance',
    customerPhone: '+1 415 555 0142',
    customerEmail: 'nadia@example.com',
    deliveryAddress: '420 Jackson St',
    city: 'San Francisco',
    paymentMethod: 'cod',
    idempotencyKey: 'idem-12345678',
  });
  assert.equal(good.valid, true);
  assert.equal(good.normalized?.paymentMethod, 'cod');
});

test('validateUploadFile rejects unsafe MIME types and oversized files', () => {
  assert.equal(validateUploadFile('image/png', 'photo.png', 1024).valid, true);
  assert.equal(validateUploadFile('image/svg+xml', 'xss.svg', 512).valid, false);
  assert.equal(validateUploadFile('application/javascript', 'evil.js', 512).valid, false);
  assert.equal(validateUploadFile('image/jpeg', 'huge.jpg', 10 * 1024 * 1024).valid, false);
});

test('verifyUploadMagicBytes blocks spoofed headers and executable scripts', () => {
  const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  const spoofedPng = Buffer.from('<script>alert(1)</script>', 'utf8');
  assert.equal(verifyUploadMagicBytes(validPng, 'crochet.png').valid, true);
  assert.equal(verifyUploadMagicBytes(spoofedPng, 'evil.png').valid, false);

  const validJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]);
  assert.equal(verifyUploadMagicBytes(validJpg, 'bag.jpg').valid, true);
  assert.equal(verifyUploadMagicBytes(Buffer.from('MZ\x90\x00', 'ascii'), 'fake.jpg').valid, false);

  const validPdf = Buffer.from('%PDF-1.7\n...', 'utf8');
  assert.equal(verifyUploadMagicBytes(validPdf, 'receipt.pdf').valid, true);
  assert.equal(verifyUploadMagicBytes(Buffer.from('<html></html>', 'utf8'), 'fake.pdf').valid, false);

  assert.equal(verifyUploadMagicBytes(Buffer.from('Plain crochet note', 'utf8'), 'note.txt').valid, true);
  assert.equal(verifyUploadMagicBytes(Buffer.from('<script>evil()</script>', 'utf8'), 'note.txt').valid, false);
});

test('RFC 6238 TOTP MFA generates and verifies 6-digit codes and recovery codes', () => {
  const secret = generateTotpSecret();
  assert.ok(secret.length >= 16);
  const now = 1_765_000_000_000;
  const code = generateTotpCode(secret, now);
  assert.match(code, /^\d{6}$/);
  assert.equal(verifyTotpCode(secret, code, now), true);
  assert.equal(verifyTotpCode(secret, code, now + 29_000), true);
  assert.equal(verifyTotpCode(secret, '000000', now), code === '000000');

  const uri = buildOtpAuthUri('amina@maisonapex.com', 'Maison Apex Crochet', secret);
  assert.ok(uri.startsWith('otpauth://totp/Maison%20Apex%20Crochet'));

  const recovery = generateRecoveryCodes(6);
  assert.equal(recovery.length, 6);
  assert.match(recovery[0], /^[A-F0-9]{4}-[A-F0-9]{4}$/);
});

test('hasUnsafeObjectKeys catches prototype pollution payloads including nested keys', () => {
  assert.equal(hasUnsafeObjectKeys({ name: 'Bag', quantity: 2 }), false);
  const protoPayload = JSON.parse('{"__proto__": {"isAdmin": true}}');
  assert.equal(hasUnsafeObjectKeys(protoPayload), true);
  assert.equal(hasUnsafeObjectKeys({ nested: { constructor: { prototype: {} } } }), true);
});

test('computeAlertLevel distinguishes ready_made out_of_stock from made_to_order low_stock', () => {
  assert.equal(computeAlertLevel(0, 5, 'ready_made'), 'out_of_stock');
  assert.equal(computeAlertLevel(0, 5, 'made_to_order'), 'low_stock');
});

test('shouldProvisionAdminFromEnv respects custom password across cold starts while honoring env rotation', () => {
  const initialDigest = computeAdminEnvDigest('InitialOwnerPass#1');
  const rotatedDigest = computeAdminEnvDigest('RotatedOwnerPass#2');
  assert.notEqual(initialDigest, rotatedDigest);
  assert.equal(computeAdminEnvDigest('   '), '');

  // Unset password + env present -> must provision
  assert.equal(
    shouldProvisionAdminFromEnv({
      passwordSource: 'unset',
      envInitial: 'InitialOwnerPass#1',
      envDigest: initialDigest,
      storedDigest: '',
    }),
    true
  );

  // Custom password already set & env matches previously provisioned digest -> preserve custom password
  assert.equal(
    shouldProvisionAdminFromEnv({
      passwordSource: 'custom_changed',
      envInitial: 'InitialOwnerPass#1',
      envDigest: initialDigest,
      storedDigest: initialDigest,
    }),
    false
  );

  // Admin changed/set new env credential after an earlier custom_changed state -> re-provision from env
  assert.equal(
    shouldProvisionAdminFromEnv({
      passwordSource: 'custom_changed',
      envInitial: 'RotatedOwnerPass#2',
      envDigest: rotatedDigest,
      storedDigest: initialDigest,
    }),
    true
  );

  // Missing env -> never provision
  assert.equal(
    shouldProvisionAdminFromEnv({
      passwordSource: 'unset',
      envInitial: '',
      envDigest: '',
      storedDigest: '',
    }),
    false
  );
});

test('isAllowedOriginHost matches hostHeader, Vercel preview/prod domains, and rejects foreign origins', () => {
  assert.equal(
    isAllowedOriginHost({
      origin: 'https://maison-apex.vercel.app',
      hostHeader: 'maison-apex.vercel.app',
    }),
    true
  );
  assert.equal(
    isAllowedOriginHost({
      origin: 'https://maison-apex-git-main.vercel.app',
      hostHeader: 'localhost:3000',
      vercelUrl: 'maison-apex-git-main.vercel.app',
      vercelProdUrl: 'https://maison-apex.vercel.app',
    }),
    true
  );
  assert.equal(
    isAllowedOriginHost({
      origin: 'https://evil-attacker.example',
      hostHeader: 'maison-apex.vercel.app',
      vercelUrl: 'maison-apex.vercel.app',
    }),
    false
  );
});

