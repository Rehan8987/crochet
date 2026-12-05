import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AlertLevel,
  AvailabilityType,
  calculateOrderTotals,
  CheckoutInput,
  computeAdminEnvDigest,
  computeAlertLevel,
  generateReference,
  scryptHashPassword,
  shouldEmitInventoryAlert,
  shouldProvisionAdminFromEnv,
} from './domain.js';

function resolveDatabasePath(): string {
  const explicit = (process.env.SQLITE_DB_PATH ?? '').trim();
  if (explicit) {
    const resolved = path.resolve(explicit);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    return resolved;
  }

  const localDataDir = path.resolve(process.cwd(), 'data');
  const localDbPath = path.join(localDataDir, 'apex_commerce.db');

  if (process.env.VERCEL) {
    const tmpDir = '/tmp/maison-apex-data';
    fs.mkdirSync(tmpDir, { recursive: true });
    const tmpDbPath = path.join(tmpDir, 'apex_commerce.db');
    if (!fs.existsSync(tmpDbPath) && fs.existsSync(localDbPath)) {
      fs.copyFileSync(localDbPath, tmpDbPath);
    }
    return tmpDbPath;
  }

  if (!fs.existsSync(localDataDir)) {
    fs.mkdirSync(localDataDir, { recursive: true });
  }
  return localDbPath;
}

export const DB_PATH = resolveDatabasePath();
export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
`);

function ensureColumn(table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function initSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      name TEXT NOT NULL DEFAULT 'AMINA MALIK',
      email TEXT NOT NULL DEFAULT 'amina.malik@maisonapex.com',
      password_salt TEXT,
      password_hash TEXT,
      must_change_password INTEGER NOT NULL DEFAULT 1,
      password_source TEXT NOT NULL DEFAULT 'unset',
      mfa_enabled INTEGER NOT NULL DEFAULT 0,
      mfa_secret TEXT DEFAULT '',
      mfa_backup_hashes_json TEXT DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE,
      phone TEXT NOT NULL,
      password_salt TEXT,
      password_hash TEXT,
      default_address TEXT DEFAULT '',
      default_city TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      subject_type TEXT NOT NULL CHECK (subject_type IN ('admin', 'customer', 'admin_mfa_pending')),
      subject_id INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'customer', 'mfa_pending')),
      ip_address TEXT,
      user_agent TEXT,
      last_active_at TEXT NOT NULL DEFAULT '',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS login_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      identifier TEXT NOT NULL,
      ip_address TEXT NOT NULL,
      success INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL UNIQUE,
      description TEXT DEFAULT '',
      display_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS product_designs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      description TEXT DEFAULT '',
      file_url TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      design_id INTEGER REFERENCES product_designs(id) ON DELETE SET NULL,
      price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
      compare_at_price_cents INTEGER DEFAULT NULL,
      discount_percent INTEGER NOT NULL DEFAULT 0,
      stock_qty INTEGER NOT NULL DEFAULT 0,
      reserved_qty INTEGER NOT NULL DEFAULT 0,
      sold_qty INTEGER NOT NULL DEFAULT 0,
      restocked_qty INTEGER NOT NULL DEFAULT 0,
      damaged_qty INTEGER NOT NULL DEFAULT 0,
      low_stock_threshold INTEGER NOT NULL DEFAULT 5,
      is_available INTEGER NOT NULL DEFAULT 1,
      is_published INTEGER NOT NULL DEFAULT 1,
      is_featured INTEGER NOT NULL DEFAULT 0,
      display_order INTEGER NOT NULL DEFAULT 0,
      image_url TEXT NOT NULL DEFAULT '',
      variants_json TEXT NOT NULL DEFAULT '[]',
      materials TEXT NOT NULL DEFAULT '',
      dimensions TEXT NOT NULL DEFAULT '',
      colors_json TEXT NOT NULL DEFAULT '[]',
      sizes_json TEXT NOT NULL DEFAULT '[]',
      care_instructions TEXT NOT NULL DEFAULT '',
      availability_type TEXT NOT NULL DEFAULT 'ready_made',
      preparation_time TEXT NOT NULL DEFAULT 'Ships in 1-2 business days',
      gallery_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inventory_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name TEXT NOT NULL,
      product_sku TEXT NOT NULL,
      movement_type TEXT NOT NULL CHECK (movement_type IN ('restock', 'sale', 'reservation', 'release', 'adjustment', 'damage', 'return')),
      qty_delta INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      reference TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      actor TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inventory_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      product_name TEXT NOT NULL,
      product_sku TEXT NOT NULL,
      level TEXT NOT NULL CHECK (level IN ('normal', 'low_stock', 'critical', 'out_of_stock')),
      remaining_qty INTEGER NOT NULL,
      threshold_qty INTEGER NOT NULL,
      acknowledged INTEGER NOT NULL DEFAULT 0,
      acknowledged_by TEXT DEFAULT '',
      acknowledged_at TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS carts (
      id TEXT PRIMARY KEY,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      ip_address TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cart_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cart_id TEXT NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      variant_label TEXT NOT NULL DEFAULT 'Standard',
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(cart_id, product_id, variant_label)
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_ref TEXT NOT NULL UNIQUE,
      idempotency_key TEXT NOT NULL UNIQUE,
      cart_id TEXT DEFAULT '',
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      customer_email TEXT DEFAULT '',
      delivery_address TEXT NOT NULL,
      city TEXT NOT NULL,
      notes TEXT DEFAULT '',
      subtotal_cents INTEGER NOT NULL,
      delivery_cents INTEGER NOT NULL DEFAULT 0,
      discount_cents INTEGER NOT NULL DEFAULT 0,
      total_cents INTEGER NOT NULL,
      payment_method TEXT NOT NULL CHECK (payment_method IN ('cod', 'card')),
      payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending', 'paid', 'failed', 'refunded')),
      order_status TEXT NOT NULL DEFAULT 'confirmed' CHECK (order_status IN ('pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'returned')),
      fulfillment_status TEXT NOT NULL DEFAULT 'unfulfilled',
      is_archived INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT DEFAULT '',
      ip_address TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name TEXT NOT NULL,
      product_sku TEXT NOT NULL,
      variant_label TEXT NOT NULL DEFAULT 'Standard',
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price_cents INTEGER NOT NULL,
      discount_cents INTEGER NOT NULL DEFAULT 0,
      tax_cents INTEGER NOT NULL DEFAULT 0,
      line_total_cents INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_ref TEXT NOT NULL UNIQUE,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      order_ref TEXT NOT NULL,
      method TEXT NOT NULL CHECK (method IN ('cod', 'card')),
      provider TEXT NOT NULL DEFAULT 'cod_offline',
      provider_tx_id TEXT DEFAULT '',
      amount_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'refunded')),
      reconciliation_status TEXT NOT NULL DEFAULT 'unreconciled' CHECK (reconciliation_status IN ('unreconciled', 'reconciled', 'disputed')),
      failure_reason TEXT DEFAULT '',
      verified_by TEXT DEFAULT '',
      verified_at TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS refunds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      refund_ref TEXT NOT NULL UNIQUE,
      payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      amount_cents INTEGER NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'processed',
      processed_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customer_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_key TEXT NOT NULL,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
      order_ref TEXT NOT NULL UNIQUE,
      customer_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT DEFAULT '',
      delivery_address TEXT NOT NULL,
      city TEXT NOT NULL,
      order_date TEXT NOT NULL,
      products_summary TEXT NOT NULL,
      quantities_summary TEXT NOT NULL,
      variants_summary TEXT NOT NULL,
      unit_prices_summary TEXT NOT NULL,
      subtotal_cents INTEGER NOT NULL,
      delivery_cents INTEGER NOT NULL,
      discount_cents INTEGER NOT NULL,
      final_amount_cents INTEGER NOT NULL,
      payment_method TEXT NOT NULL,
      payment_status TEXT NOT NULL,
      order_status TEXT NOT NULL,
      notes TEXT DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_ref TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK (type IN ('support', 'complaint')),
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      customer_name TEXT NOT NULL,
      customer_email TEXT DEFAULT '',
      customer_phone TEXT NOT NULL,
      order_ref TEXT DEFAULT '',
      category TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
      subject TEXT NOT NULL,
      description TEXT NOT NULL,
      attachment_url TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
      resolution_notes TEXT DEFAULT '',
      resolved_at TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      sender_role TEXT NOT NULL CHECK (sender_role IN ('customer', 'admin')),
      sender_name TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('product_image', 'product_design', 'document', 'complaint_attachment', 'temp_upload')),
      url TEXT NOT NULL,
      uploaded_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL CHECK (channel IN ('system', 'email')),
      recipient TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      event_type TEXT NOT NULL,
      delivery_status TEXT NOT NULL DEFAULT 'recorded',
      error_message TEXT DEFAULT '',
      read_by_admin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      ip_address TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cache_entries (
      cache_key TEXT PRIMARY KEY,
      cache_group TEXT NOT NULL CHECK (cache_group IN ('order_cache', 'payment_cache', 'report_cache', 'dashboard_stats')),
      payload_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS store_config (
      config_key TEXT PRIMARY KEY,
      config_value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_orders_archived ON orders(is_archived, created_at);
    CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_phone, customer_email);
    CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
    CREATE INDEX IF NOT EXISTS idx_customer_records_search ON customer_records(customer_name, phone, order_ref);
    CREATE INDEX IF NOT EXISTS idx_alerts_product ON inventory_alerts(product_id, acknowledged, created_at);
    CREATE INDEX IF NOT EXISTS idx_tickets_ref ON tickets(ticket_ref, status);
    CREATE INDEX IF NOT EXISTS idx_login_attempts_ip ON login_attempts(identifier, ip_address, created_at);
  `);

  // Safe non-destructive upgrades for existing databases
  ensureColumn('admins', 'mfa_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('admins', 'mfa_secret', "TEXT DEFAULT ''");
  ensureColumn('admins', 'mfa_backup_hashes_json', "TEXT DEFAULT '[]'");
  ensureColumn('sessions', 'last_active_at', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('products', 'materials', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('products', 'dimensions', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('products', 'colors_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('products', 'sizes_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('products', 'care_instructions', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('products', 'availability_type', "TEXT NOT NULL DEFAULT 'ready_made'");
  ensureColumn('products', 'preparation_time', "TEXT NOT NULL DEFAULT 'Ships in 1-2 business days'");
  ensureColumn('products', 'gallery_json', "TEXT NOT NULL DEFAULT '[]'");

  // Upgrade legacy sessions CHECK constraints so MFA pending challenges can be persisted
  const sessionsMaster = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sessions'`).get() as
    | { sql: string }
    | undefined;
  if (sessionsMaster?.sql && !sessionsMaster.sql.includes('admin_mfa_pending')) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`
        CREATE TABLE sessions_migrated (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          token_hash TEXT NOT NULL UNIQUE,
          subject_type TEXT NOT NULL CHECK (subject_type IN ('admin', 'customer', 'admin_mfa_pending')),
          subject_id INTEGER NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('admin', 'customer', 'mfa_pending')),
          ip_address TEXT,
          user_agent TEXT,
          last_active_at TEXT NOT NULL DEFAULT '',
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        INSERT INTO sessions_migrated (id, token_hash, subject_type, subject_id, role, ip_address, user_agent, last_active_at, expires_at, created_at)
        SELECT id, token_hash, subject_type, subject_id, role, ip_address, user_agent, last_active_at, expires_at, created_at FROM sessions;
        DROP TABLE sessions;
        ALTER TABLE sessions_migrated RENAME TO sessions;
      `);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

export function ensureAdminAndConfig(): void {
  const now = new Date().toISOString();
  const existingAdmin = db.prepare(`SELECT * FROM admins WHERE id = 1`).get() as
    | {
        id: number;
        name: string;
        email: string;
        password_salt: string | null;
        password_hash: string | null;
        must_change_password: number;
        password_source: string;
      }
    | undefined;

  const envInitial = (process.env.ADMIN_INITIAL_PASSWORD ?? '').trim();
  const envDigest = computeAdminEnvDigest(envInitial);
  const storedDigestRow = db
    .prepare(`SELECT config_value FROM store_config WHERE config_key = 'admin_env_provision_digest'`)
    .get() as { config_value: string } | undefined;
  const storedDigest = storedDigestRow?.config_value ?? '';

  if (!existingAdmin) {
    if (envInitial) {
      const { salt, hash } = scryptHashPassword(envInitial);
      db.prepare(
        `INSERT INTO admins (id, name, email, password_salt, password_hash, must_change_password, password_source, mfa_enabled, mfa_secret, mfa_backup_hashes_json, updated_at)
         VALUES (1, 'AMINA MALIK', 'amina.malik@maisonapex.com', ?, ?, 1, 'env', 0, '', '[]', ?)`
      ).run(salt, hash, now);
    } else {
      db.prepare(
        `INSERT INTO admins (id, name, email, password_salt, password_hash, must_change_password, password_source, mfa_enabled, mfa_secret, mfa_backup_hashes_json, updated_at)
         VALUES (1, 'AMINA MALIK', 'amina.malik@maisonapex.com', NULL, NULL, 1, 'unset', 0, '', '[]', ?)`
      ).run(now);
    }
  } else {
    if (existingAdmin.name !== 'AMINA MALIK') {
      db.prepare(`UPDATE admins SET name = 'AMINA MALIK', updated_at = ? WHERE id = 1`).run(now);
    }
    const provisionFromEnv = shouldProvisionAdminFromEnv({
      passwordSource: existingAdmin.password_source,
      envInitial,
      envDigest,
      storedDigest,
    });
    if (provisionFromEnv) {
      const { salt, hash } = scryptHashPassword(envInitial);
      db.prepare(
        `UPDATE admins SET password_salt = ?, password_hash = ?, must_change_password = 1, password_source = 'env', updated_at = ? WHERE id = 1`
      ).run(salt, hash, now);
    }
  }

  if (envDigest && envDigest !== storedDigest) {
    db.prepare(
      `INSERT INTO store_config (config_key, config_value, updated_at)
       VALUES ('admin_env_provision_digest', ?, ?)
       ON CONFLICT(config_key) DO UPDATE SET config_value = excluded.config_value, updated_at = excluded.updated_at`
    ).run(envDigest, now);
  }

  const defaultConfig: Record<string, string> = {
    store_name: 'Maison Apex Crochet',
    announcement_text: 'Complimentary tracked courier delivery on handmade crochet orders over $150.',
    announcement_enabled: 'true',
    hero_kicker: 'Handmade Crochet Atelier · Small-Batch Cotton',
    hero_title: 'Handcrafted Crochet Pieces Made Stitch by Stitch',
    hero_subtitle:
      'Bespoke granny-square totes, everlasting floral bouquets, amigurumi companions, and heirloom throws crocheted with 100% combed cotton.',
    hero_image_url: '/src/assets/images/hero_crochet_atelier_1796502422280.jpg',
    delivery_fee_cents: '1200',
    free_shipping_threshold_cents: '15000',
    auto_archive_rule: 'on_delivered',
    allow_negative_stock: 'false',
    support_email: 'concierge@maisonapex.com',
    social_instagram: 'https://instagram.com/maisonapexcrochet',
    social_pinterest: 'https://pinterest.com/maisonapexcrochet',
  };

  const insertCfg = db.prepare(
    `INSERT OR IGNORE INTO store_config (config_key, config_value, updated_at) VALUES (?, ?, ?)`
  );
  for (const [k, v] of Object.entries(defaultConfig)) {
    insertCfg.run(k, v, now);
  }
}

export function getStoreConfig(): Record<string, string> {
  const rows = db.prepare(`SELECT config_key, config_value FROM store_config`).all() as Array<{
    config_key: string;
    config_value: string;
  }>;
  const out: Record<string, string> = {};
  for (const r of rows) {
    out[r.config_key] = r.config_value;
  }
  return out;
}

export function evaluateProductAlert(productId: number, actor = 'system'): void {
  const product = db
    .prepare(`SELECT id, name, sku, stock_qty, low_stock_threshold, availability_type FROM products WHERE id = ?`)
    .get(productId) as
    | {
        id: number;
        name: string;
        sku: string;
        stock_qty: number;
        low_stock_threshold: number;
        availability_type: AvailabilityType;
      }
    | undefined;
  if (!product) return;

  const nextLevel = computeAlertLevel(
    product.stock_qty,
    product.low_stock_threshold,
    product.availability_type ?? 'ready_made'
  );
  const lastAlert = db
    .prepare(
      `SELECT level, acknowledged, created_at FROM inventory_alerts WHERE product_id = ? ORDER BY id DESC LIMIT 1`
    )
    .get(productId) as { level: AlertLevel; acknowledged: number; created_at: string } | undefined;

  const shouldEmit = shouldEmitInventoryAlert({
    previousLevel: lastAlert ? lastAlert.level : null,
    nextLevel,
    lastAlertTimestampMs: lastAlert ? Date.parse(lastAlert.created_at) : null,
    lastAlertAcknowledged: lastAlert ? lastAlert.acknowledged === 1 : false,
    nowMs: Date.now(),
  });

  if (shouldEmit) {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO inventory_alerts (product_id, product_name, product_sku, level, remaining_qty, threshold_qty, acknowledged, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
    ).run(
      product.id,
      product.name,
      product.sku,
      nextLevel,
      product.stock_qty,
      product.low_stock_threshold,
      now
    );

    const levelLabel = nextLevel.replace('_', ' ').toUpperCase();
    db.prepare(
      `INSERT INTO notifications (channel, recipient, subject, body, event_type, delivery_status, created_at)
       VALUES ('system', 'AMINA MALIK', ?, ?, 'inventory_alert', 'recorded', ?)`
    ).run(
      `${levelLabel}: ${product.name} (${product.sku})`,
      `Product ${product.name} has ${product.stock_qty} units remaining (threshold: ${product.low_stock_threshold}). Triggered by ${actor}.`,
      now
    );
  }
}

export function syncCustomerRecordForOrder(orderId: number): void {
  const order = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(orderId) as Record<string, unknown> | undefined;
  if (!order) return;

  const items = db.prepare(`SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC`).all(orderId) as Array<{
    product_name: string;
    quantity: number;
    variant_label: string;
    unit_price_cents: number;
  }>;

  const productsSummary = items.map((i) => i.product_name).join(' | ');
  const quantitiesSummary = items.map((i) => `${i.product_name}: ${i.quantity}`).join(' | ');
  const variantsSummary = items.map((i) => i.variant_label).join(' | ');
  const unitPricesSummary = items.map((i) => `$${(i.unit_price_cents / 100).toFixed(2)}`).join(' | ');
  const customerKey = `${String(order.customer_phone).trim()}|${String(order.customer_email || '').trim().toLowerCase()}`;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO customer_records (
      customer_key, customer_id, order_id, order_ref, customer_name, phone, email,
      delivery_address, city, order_date, products_summary, quantities_summary,
      variants_summary, unit_prices_summary, subtotal_cents, delivery_cents,
      discount_cents, final_amount_cents, payment_method, payment_status, order_status,
      notes, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(order_id) DO UPDATE SET
      customer_name = excluded.customer_name,
      phone = excluded.phone,
      email = excluded.email,
      delivery_address = excluded.delivery_address,
      city = excluded.city,
      products_summary = excluded.products_summary,
      quantities_summary = excluded.quantities_summary,
      variants_summary = excluded.variants_summary,
      unit_prices_summary = excluded.unit_prices_summary,
      subtotal_cents = excluded.subtotal_cents,
      delivery_cents = excluded.delivery_cents,
      discount_cents = excluded.discount_cents,
      final_amount_cents = excluded.final_amount_cents,
      payment_method = excluded.payment_method,
      payment_status = excluded.payment_status,
      order_status = excluded.order_status,
      notes = excluded.notes,
      updated_at = excluded.updated_at`
  ).run(
    customerKey,
    order.customer_id as number | null,
    orderId,
    String(order.order_ref),
    String(order.customer_name),
    String(order.customer_phone),
    String(order.customer_email ?? ''),
    String(order.delivery_address),
    String(order.city),
    String(order.created_at),
    productsSummary,
    quantitiesSummary,
    variantsSummary,
    unitPricesSummary,
    Number(order.subtotal_cents),
    Number(order.delivery_cents),
    Number(order.discount_cents),
    Number(order.total_cents),
    String(order.payment_method),
    String(order.payment_status),
    String(order.order_status),
    String(order.notes ?? ''),
    now
  );
}

export function logAudit(
  actor: string,
  action: string,
  entityType: string,
  entityId: string | number,
  details: Record<string, unknown>,
  ipAddress = ''
): void {
  db.prepare(
    `INSERT INTO audit_logs (actor, action, entity_type, entity_id, details_json, ip_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(actor, action, entityType, String(entityId), JSON.stringify(details), ipAddress, new Date().toISOString());
}

export function seedOrUpgradeCrochetCatalog(): void {
  const prodCount = (db.prepare(`SELECT COUNT(*) AS c FROM products`).get() as { c: number }).c;
  const hasOldSeed = Boolean(db.prepare(`SELECT id FROM products WHERE sku = 'APX-CR-101'`).get());

  // Never overwrite real user-modified/added products if crochet catalog already exists
  if (prodCount > 0 && !hasOldSeed) {
    return;
  }

  const now = new Date().toISOString();
  const earlier = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();

  db.exec('BEGIN IMMEDIATE');
  try {
    // If transitioning from the initial non-crochet placeholder seed, preserve any real orders
    // (order_items store immutable snapshots, and ON DELETE SET NULL keeps order history 100% intact)
    if (hasOldSeed) {
      db.prepare(`DELETE FROM cart_items`).run();
      db.prepare(`DELETE FROM products WHERE sku IN ('APX-CR-101','APX-LT-204','APX-TX-302','APX-DC-408','APX-GL-512','APX-ST-605')`).run();
      db.prepare(`DELETE FROM categories WHERE slug IN ('tableware-ceramics','architectural-lighting','organic-textiles','desk-carry','glassware')`).run();
      db.prepare(`DELETE FROM product_designs WHERE code IN ('DSN-OE-01','DSN-MB-02','DSN-HA-03')`).run();
      db.prepare(`UPDATE store_config SET config_value = 'Maison Apex Crochet' WHERE config_key = 'store_name'`).run();
      db.prepare(`UPDATE store_config SET config_value = 'Complimentary tracked courier delivery on handmade crochet orders over $150.' WHERE config_key = 'announcement_text'`).run();
      db.prepare(`UPDATE store_config SET config_value = 'Handmade Crochet Atelier · Small-Batch Cotton' WHERE config_key = 'hero_kicker'`).run();
      db.prepare(`UPDATE store_config SET config_value = 'Handcrafted Crochet Pieces Made Stitch by Stitch' WHERE config_key = 'hero_title'`).run();
      db.prepare(`UPDATE store_config SET config_value = 'Bespoke granny-square totes, everlasting floral bouquets, amigurumi companions, and heirloom throws crocheted with 100% combed cotton.' WHERE config_key = 'hero_subtitle'`).run();
      db.prepare(`UPDATE store_config SET config_value = '/src/assets/images/hero_crochet_atelier_1796502422280.jpg' WHERE config_key = 'hero_image_url'`).run();
      db.prepare(`UPDATE store_config SET config_value = '1200' WHERE config_key = 'delivery_fee_cents'`).run();
      db.prepare(`UPDATE store_config SET config_value = '15000' WHERE config_key = 'free_shipping_threshold_cents'`).run();
    }

    const categories = [
      ['Crochet Bags & Totes', 'crochet-bags-totes', 'Hand-crocheted granny square totes, market bags, and everyday carryalls.', 1],
      ['Crochet Flowers & Bouquets', 'crochet-flowers-bouquets', 'Everlasting hand-stitched floral stems and wrapped gift bouquets.', 2],
      ['Keychains & Bag Charms', 'crochet-keychains-charms', 'Miniature amigurumi fruit and botanical charms with solid brass clasps.', 3],
      ['Amigurumi Dolls', 'amigurumi-dolls', 'Soft combed-cotton heirloom plush animals and stitched characters.', 4],
      ['Blankets & Home Throws', 'blankets-home-throws', 'Chunky cable-stitch and puff-stitch crochet throws for living spaces.', 5],
    ];
    const catIds: number[] = [];
    for (const [name, slug, description, order] of categories) {
      db.prepare(
        `INSERT OR IGNORE INTO categories (name, slug, description, display_order, created_at) VALUES (?, ?, ?, ?, ?)`
      ).run(name, slug, description, order, now);
      const row = db.prepare(`SELECT id FROM categories WHERE slug = ?`).get(slug) as { id: number };
      catIds.push(row.id);
    }

    const designs = [
      ['Daisy Granny Motif', 'CR-DGM-01', 'Classic 3D floral granny-square geometry worked in sage and cream cotton.', '/src/assets/images/crochet_tote_bag_1796502422392.jpg'],
      ['Botanical Stem Stitch', 'CR-BSS-02', 'Wire-supported petal and leaf crochet construction for everlasting bouquets.', '/src/assets/images/crochet_flower_bouquet_1796502423326.jpg'],
      ['Heirloom Cable & Puff', 'CR-HCP-03', 'Raised architectural cable and bobble crochet stitchwork in heavyweight yarn.', '/src/assets/images/crochet_cardigan_throw_1796502423341.jpg'],
    ];
    const dsnIds: number[] = [];
    for (const [name, code, description, fileUrl] of designs) {
      db.prepare(
        `INSERT OR IGNORE INTO product_designs (name, code, description, file_url, created_at) VALUES (?, ?, ?, ?, ?)`
      ).run(name, code, description, fileUrl, now);
      const row = db.prepare(`SELECT id FROM product_designs WHERE code = ?`).get(code) as { id: number };
      dsnIds.push(row.id);
    }

    const crochetProducts = [
      {
        sku: 'CR-BG-101',
        name: 'Sage & Cream Daisy Granny-Square Crochet Bag',
        slug: 'sage-daisy-crochet-bag',
        description:
          'Hand-crocheted daisy motif tote reinforced with braided cotton straps and tight double-crochet base for daily essentials.',
        categoryId: catIds[0],
        designId: dsnIds[0],
        priceCents: 6800,
        compareAtCents: 7800,
        discountPercent: 13,
        stockQty: 14,
        soldQty: 9,
        restockedQty: 23,
        threshold: 5,
        featured: 1,
        order: 1,
        imageUrl: '/src/assets/images/crochet_tote_bag_1796502422392.jpg',
        gallery: [
          '/src/assets/images/crochet_tote_bag_1796502422392.jpg',
          '/src/assets/images/hero_crochet_atelier_1796502422280.jpg',
        ],
        variants: ['Sage & Cream / Medium', 'Oatmeal & Terracotta / Medium'],
        colors: ['Sage Green', 'Cream Ivory', 'Butter Yellow'],
        sizes: ['Medium (34 × 32 cm)', 'Large Market (40 × 36 cm)'],
        materials: '100% Mercerized Combed Cotton Yarn',
        dimensions: '34 cm W × 32 cm H × 10 cm D (Strap drop 26 cm)',
        careInstructions: 'Spot clean or hand wash cold with mild soap. Reshape and dry flat away from direct heat.',
        availabilityType: 'ready_made',
        preparationTime: 'Ready to ship · Dispatches within 24 hours',
      },
      {
        sku: 'CR-FL-202',
        name: 'Sunburst & Lavender Everlasting Crochet Flower Bouquet',
        slug: 'sunburst-lavender-crochet-bouquet',
        description:
          'Three hand-stitched crochet sunflowers, four white daisies, and four lavender sprigs wrapped in natural linen paper with twine.',
        categoryId: catIds[1],
        designId: dsnIds[1],
        priceCents: 4200,
        compareAtCents: null,
        discountPercent: 0,
        stockQty: 4, // Below threshold 5 -> Low Stock Alert!
        soldQty: 18,
        restockedQty: 22,
        threshold: 5,
        featured: 1,
        order: 2,
        imageUrl: '/src/assets/images/crochet_flower_bouquet_1796502423326.jpg',
        gallery: [
          '/src/assets/images/crochet_flower_bouquet_1796502423326.jpg',
          '/src/assets/images/hero_crochet_atelier_1796502422280.jpg',
        ],
        variants: ['Sunflower & Lavender Wrap', 'Daisy Meadow Wrap'],
        colors: ['Sunflower Gold', 'Lavender Violet', 'Cream White'],
        sizes: ['Standard Bouquet (11 Stems)'],
        materials: '4-Ply Milk Cotton Yarn, Coated Floral Stem Wire, Linen Kraft Wrap',
        dimensions: '36 cm Height × 24 cm Bouquet Span',
        careInstructions: 'Dust gently with a dry soft brush or cool air. Keep dry to protect internal stem wire.',
        availabilityType: 'ready_made',
        preparationTime: 'Ready to ship · Dispatches in 1–2 business days',
      },
      {
        sku: 'CR-KC-303',
        name: 'Strawberry & Tulip Handmade Crochet Keychain Charm',
        slug: 'strawberry-tulip-crochet-keychain',
        description:
          'Pocket-sized hand-stitched amigurumi strawberry with blossom leaf and pastel tulip charm finished with swivel brass clasps.',
        categoryId: catIds[2],
        designId: dsnIds[1],
        priceCents: 1600,
        compareAtCents: 2000,
        discountPercent: 20,
        stockQty: 28,
        soldQty: 31,
        restockedQty: 59,
        threshold: 10,
        featured: 1,
        order: 3,
        imageUrl: '/src/assets/images/crochet_keychain_charm_1796502422655.jpg',
        gallery: [
          '/src/assets/images/crochet_keychain_charm_1796502422655.jpg',
        ],
        variants: ['Strawberry Charm', 'Blush Tulip Charm', 'Duo Gift Pair'],
        colors: ['Berry Red', 'Blush Pink', 'Moss Green'],
        sizes: ['Compact Charm (7 cm)'],
        materials: 'Fine Combed Cotton, Hypoallergenic Polyfill, Antique Brass Clasp',
        dimensions: '7 cm × 4.5 cm (excluding brass clasp)',
        careInstructions: 'Gentle cold spot clean only; pat dry with clean towel.',
        availabilityType: 'ready_made',
        preparationTime: 'Ready to ship · Dispatches within 24 hours',
      },
      {
        sku: 'CR-DL-404',
        name: 'Sage Vest Bunny Crochet Amigurumi Doll',
        slug: 'sage-vest-bunny-crochet-doll',
        description:
          'Collectible hand-crocheted oat bunny plush wearing a removable moss-sage button vest with stitched facial details.',
        categoryId: catIds[3],
        designId: dsnIds[0],
        priceCents: 5400,
        compareAtCents: null,
        discountPercent: 0,
        stockQty: 7,
        soldQty: 12,
        restockedQty: 19,
        threshold: 5,
        featured: 1,
        order: 4,
        imageUrl: '/src/assets/images/crochet_amigurumi_doll_1796502423455.jpg',
        gallery: [
          '/src/assets/images/crochet_amigurumi_doll_1796502423455.jpg',
          '/src/assets/images/hero_crochet_atelier_1796502422280.jpg',
        ],
        variants: ['Oat Bunny / Sage Vest', 'Cream Bunny / Mustard Vest'],
        colors: ['Warm Oat', 'Sage Green', 'Rose Blush'],
        sizes: ['Seated 26 cm Tall'],
        materials: '100% Organic Baby Cotton Yarn, Hypoallergenic Fiberfill, Wooden Buttons',
        dimensions: '26 cm Tall (ear tip to base) × 15 cm Wide',
        careInstructions: 'Hand wash gently in cool water. Air dry flat; do not tumble dry.',
        availabilityType: 'customizable',
        preparationTime: 'Handmade · 2–4 business days for custom vest colors',
      },
      {
        sku: 'CR-TH-505',
        name: 'Heirloom Cable & Puff Stitch Crochet Throw Blanket',
        slug: 'heirloom-cable-crochet-throw',
        description:
          'Substantial hand-crocheted living room throw crafted in braided cable and textured puff stitches with a hand-sewn leather maker tag.',
        categoryId: catIds[4],
        designId: dsnIds[2],
        priceCents: 14500,
        compareAtCents: 16500,
        discountPercent: 12,
        stockQty: 3, // Critical stock below threshold 5
        soldQty: 6,
        restockedQty: 9,
        threshold: 5,
        featured: 1,
        order: 5,
        imageUrl: '/src/assets/images/crochet_cardigan_throw_1796502423341.jpg',
        gallery: [
          '/src/assets/images/crochet_cardigan_throw_1796502423341.jpg',
        ],
        variants: ['Warm Oat / 130×170cm', 'Ivory Cream / 150×200cm'],
        colors: ['Warm Oat', 'Ivory Cream'],
        sizes: ['Throw (130 × 170 cm)', 'Oversized (150 × 200 cm)'],
        materials: 'Chunky Organic Cotton-Merino Blend Yarn',
        dimensions: '130 cm × 170 cm (Approx. 1.6 kg weight)',
        careInstructions: 'Cold wool-cycle hand wash inside laundry bag. Lay flat on towel to dry.',
        availabilityType: 'made_to_order',
        preparationTime: 'Made to order · 5–7 business days handcraft lead time',
      },
      {
        sku: 'CR-ST-606',
        name: 'Atelier Granny Patchwork Mini Bag & Yarn Gift Set',
        slug: 'atelier-patchwork-mini-bag',
        description:
          'Limited-run terracotta and cream rosette granny-square mini handbag paired with a matching striped market pouch.',
        categoryId: catIds[0],
        designId: dsnIds[0],
        priceCents: 6200,
        compareAtCents: null,
        discountPercent: 0,
        stockQty: 9,
        soldQty: 5,
        restockedQty: 14,
        threshold: 5,
        featured: 0,
        order: 6,
        imageUrl: '/src/assets/images/hero_crochet_atelier_1796502422280.jpg',
        gallery: [
          '/src/assets/images/hero_crochet_atelier_1796502422280.jpg',
          '/src/assets/images/crochet_tote_bag_1796502422392.jpg',
        ],
        variants: ['Rose & Mustard Motif', 'Natural Striped Edition'],
        colors: ['Rosewood', 'Mustard Gold', 'Natural Cream'],
        sizes: ['Mini Handbag (24 × 22 cm)'],
        materials: '100% Unbleached Combed Cotton',
        dimensions: '24 cm W × 22 cm H × 8 cm D',
        careInstructions: 'Hand wash cold, press excess water in towel, reshape flat.',
        availabilityType: 'ready_made',
        preparationTime: 'Ready to ship · Dispatches in 1–2 business days',
      },
    ];

    for (const p of crochetProducts) {
      const res = db
        .prepare(
          `INSERT INTO products (
            sku, name, slug, description, category_id, design_id,
            price_cents, compare_at_price_cents, discount_percent,
            stock_qty, reserved_qty, sold_qty, restocked_qty, damaged_qty, low_stock_threshold,
            is_available, is_published, is_featured, display_order, image_url, variants_json,
            materials, dimensions, colors_json, sizes_json, care_instructions,
            availability_type, preparation_time, gallery_json,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, ?, 1, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          p.sku,
          p.name,
          p.slug,
          p.description,
          p.categoryId,
          p.designId,
          p.priceCents,
          p.compareAtCents,
          p.discountPercent,
          p.stockQty,
          p.soldQty,
          p.restockedQty,
          p.threshold,
          p.featured,
          p.order,
          p.imageUrl,
          JSON.stringify(p.variants),
          p.materials,
          p.dimensions,
          JSON.stringify(p.colors),
          JSON.stringify(p.sizes),
          p.careInstructions,
          p.availabilityType,
          p.preparationTime,
          JSON.stringify(p.gallery),
          earlier,
          now
        );
      const pid = Number(res.lastInsertRowid);
      db.prepare(
        `INSERT INTO inventory_movements (product_id, product_name, product_sku, movement_type, qty_delta, balance_after, reference, notes, actor, created_at)
         VALUES (?, ?, ?, 'restock', ?, ?, 'INIT-CROCHET', 'Initial crochet atelier inventory', 'AMINA MALIK', ?)`
      ).run(pid, p.name, p.sku, p.stockQty, p.stockQty, earlier);
      evaluateProductAlert(pid, 'AMINA MALIK');
    }

    // Ensure at least sample customer/orders exist on fresh install
    const ordCount = (db.prepare(`SELECT COUNT(*) AS c FROM orders`).get() as { c: number }).c;
    if (ordCount === 0) {
      const custAuth = scryptHashPassword('CustomerPass1!');
      const custRes = db
        .prepare(
          `INSERT INTO customers (name, email, phone, password_salt, password_hash, default_address, default_city, created_at, updated_at)
           VALUES ('Nadia Vance', 'nadia.vance@example.com', '+1 415 555 0142', ?, ?, '420 Jackson Street, Apt 4B', 'San Francisco', ?, ?)`
        )
        .run(custAuth.salt, custAuth.hash, earlier, now);
      const customerId = Number(custRes.lastInsertRowid);

      const ord1Ref = 'ORD-261201-A104F2';
      const ord1Res = db
        .prepare(
          `INSERT INTO orders (
            order_ref, idempotency_key, cart_id, customer_id, customer_name, customer_phone, customer_email,
            delivery_address, city, notes, subtotal_cents, delivery_cents, discount_cents, total_cents,
            payment_method, payment_status, order_status, fulfillment_status, is_archived, archived_at,
            ip_address, created_at, updated_at
          ) VALUES (?, 'seed-idem-1', 'seed-cart-1', ?, 'Nadia Vance', '+1 415 555 0142', 'nadia.vance@example.com',
            '420 Jackson Street, Apt 4B', 'San Francisco', 'Gift wrap requested.', 11000, 1200, 0, 12200,
            'cod', 'paid', 'delivered', 'fulfilled', 1, ?, '127.0.0.1', ?, ?)`
        )
        .run(ord1Ref, customerId, now, earlier, now);
      const ord1Id = Number(ord1Res.lastInsertRowid);
      db.prepare(
        `INSERT INTO order_items (order_id, product_id, product_name, product_sku, variant_label, quantity, unit_price_cents, discount_cents, tax_cents, line_total_cents)
         VALUES (?, 1, 'Sage & Cream Daisy Granny-Square Crochet Bag', 'CR-BG-101', 'Sage & Cream / Medium', 1, 6800, 0, 0, 6800),
                (?, 2, 'Sunburst & Lavender Everlasting Crochet Flower Bouquet', 'CR-FL-202', 'Sunflower & Lavender Wrap', 1, 4200, 0, 0, 4200)`
      ).run(ord1Id, ord1Id);
      db.prepare(
        `INSERT INTO payments (payment_ref, order_id, order_ref, method, provider, provider_tx_id, amount_cents, status, reconciliation_status, verified_by, verified_at, created_at, updated_at)
         VALUES ('PAY-261201-9910A1', ?, ?, 'cod', 'cod_offline', 'COD-REC-8821', 12200, 'paid', 'reconciled', 'AMINA MALIK', ?, ?, ?)`
      ).run(ord1Id, ord1Ref, now, earlier, now);
      syncCustomerRecordForOrder(ord1Id);

      const ord2Ref = 'ORD-261204-B209C8';
      const ord2Res = db
        .prepare(
          `INSERT INTO orders (
            order_ref, idempotency_key, cart_id, customer_id, customer_name, customer_phone, customer_email,
            delivery_address, city, notes, subtotal_cents, delivery_cents, discount_cents, total_cents,
            payment_method, payment_status, order_status, fulfillment_status, is_archived, archived_at,
            ip_address, created_at, updated_at
          ) VALUES (?, 'seed-idem-2', 'seed-cart-2', NULL, 'Tariq Mehmood', '+1 212 555 0199', 'tariq.m@example.com',
            '88 Mercer Street, Suite 3', 'New York', 'Leave with lobby.', 8600, 1200, 0, 9800,
            'cod', 'pending', 'processing', 'packed', 0, '', '127.0.0.1', ?, ?)`
        )
        .run(ord2Ref, now, now);
      const ord2Id = Number(ord2Res.lastInsertRowid);
      db.prepare(
        `INSERT INTO order_items (order_id, product_id, product_name, product_sku, variant_label, quantity, unit_price_cents, discount_cents, tax_cents, line_total_cents)
         VALUES (?, 4, 'Sage Vest Bunny Crochet Amigurumi Doll', 'CR-DL-404', 'Oat Bunny / Sage Vest', 1, 5400, 0, 0, 5400),
                (?, 3, 'Strawberry & Tulip Handmade Crochet Keychain Charm', 'CR-KC-303', 'Duo Gift Pair', 2, 1600, 0, 0, 3200)`
      ).run(ord2Id, ord2Id);
      db.prepare(
        `INSERT INTO payments (payment_ref, order_id, order_ref, method, provider, provider_tx_id, amount_cents, status, reconciliation_status, created_at, updated_at)
         VALUES ('PAY-261204-4412D7', ?, ?, 'cod', 'cod_offline', '', 9800, 'pending', 'unreconciled', ?, ?)`
      ).run(ord2Id, ord2Ref, now, now);
      syncCustomerRecordForOrder(ord2Id);

      const tktRes = db
        .prepare(
          `INSERT INTO tickets (ticket_ref, type, customer_id, customer_name, customer_email, customer_phone, order_ref, category, priority, subject, description, status, created_at, updated_at)
           VALUES ('TKT-261204-77A1C3', 'support', ?, 'Nadia Vance', 'nadia.vance@example.com', '+1 415 555 0142', ?, 'General Inquiry', 'low', 'Custom strap length on crochet tote', 'Can I request a 5cm longer crossbody strap for a custom crochet bag order?', 'open', ?, ?)`
        )
        .run(customerId, ord1Ref, now, now);
      db.prepare(
        `INSERT INTO ticket_messages (ticket_id, sender_role, sender_name, message, created_at)
         VALUES (?, 'customer', 'Nadia Vance', 'Can I request a 5cm longer crossbody strap for a custom crochet bag order?', ?)`
      ).run(Number(tktRes.lastInsertRowid), now);
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export interface PlaceOrderParams {
  cartId: string;
  customerId: number | null;
  checkout: CheckoutInput;
  ipAddress: string;
}

export interface PlaceOrderResult {
  order: Record<string, unknown>;
  items: Array<Record<string, unknown>>;
  payment: Record<string, unknown>;
  deduplicated: boolean;
}

export function placeConsolidatedOrder(params: PlaceOrderParams): PlaceOrderResult {
  const { cartId, customerId, checkout, ipAddress } = params;

  const existingOrder = db
    .prepare(`SELECT * FROM orders WHERE idempotency_key = ?`)
    .get(checkout.idempotencyKey) as Record<string, unknown> | undefined;
  if (existingOrder) {
    const items = db
      .prepare(`SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC`)
      .all(Number(existingOrder.id)) as Array<Record<string, unknown>>;
    const payment = db
      .prepare(`SELECT * FROM payments WHERE order_id = ? LIMIT 1`)
      .get(Number(existingOrder.id)) as Record<string, unknown>;
    return { order: existingOrder, items, payment, deduplicated: true };
  }

  const config = getStoreConfig();
  const deliveryFeeCents = Number(config.delivery_fee_cents ?? '1200');
  const freeThresholdCents = Number(config.free_shipping_threshold_cents ?? '15000');
  const allowNegativeStock = config.allow_negative_stock === 'true';
  const autoArchiveRule = config.auto_archive_rule ?? 'on_delivered';

  db.exec('BEGIN IMMEDIATE');
  try {
    const txExisting = db
      .prepare(`SELECT * FROM orders WHERE idempotency_key = ?`)
      .get(checkout.idempotencyKey) as Record<string, unknown> | undefined;
    if (txExisting) {
      const items = db
        .prepare(`SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC`)
        .all(Number(txExisting.id)) as Array<Record<string, unknown>>;
      const payment = db
        .prepare(`SELECT * FROM payments WHERE order_id = ? LIMIT 1`)
        .get(Number(txExisting.id)) as Record<string, unknown>;
      db.exec('COMMIT');
      return { order: txExisting, items, payment, deduplicated: true };
    }

    const cartRows = db
      .prepare(
        `SELECT ci.id AS cart_item_id, ci.product_id, ci.variant_label, ci.quantity,
                p.sku, p.name, p.price_cents, p.stock_qty, p.is_available, p.is_published, p.availability_type
         FROM cart_items ci
         JOIN products p ON p.id = ci.product_id
         WHERE ci.cart_id = ?
         ORDER BY ci.id ASC`
      )
      .all(cartId) as Array<{
      cart_item_id: number;
      product_id: number;
      variant_label: string;
      quantity: number;
      sku: string;
      name: string;
      price_cents: number;
      stock_qty: number;
      is_available: number;
      is_published: number;
      availability_type: AvailabilityType;
    }>;

    if (cartRows.length === 0) {
      throw new Error('Your shopping cart is empty.');
    }

    for (const row of cartRows) {
      if (!row.is_published || !row.is_available) {
        throw new Error(`Product "${row.name}" is currently unavailable.`);
      }
      const isMadeToOrder = row.availability_type === 'made_to_order' || row.availability_type === 'customizable';
      if (!allowNegativeStock && !isMadeToOrder && row.stock_qty < row.quantity) {
        throw new Error(
          `Insufficient stock for "${row.name}". Available: ${row.stock_qty}, requested: ${row.quantity}.`
        );
      }
    }

    const totals = calculateOrderTotals(
      cartRows.map((r) => ({ unitPriceCents: r.price_cents, quantity: r.quantity })),
      deliveryFeeCents,
      freeThresholdCents,
      0
    );

    const now = new Date().toISOString();
    const orderRef = generateReference('ORD');
    const paymentRef = generateReference('PAY');

    const initialPaymentStatus = 'pending';
    const initialOrderStatus = checkout.paymentMethod === 'cod' ? 'confirmed' : 'pending';
    const shouldArchiveImmediately =
      checkout.paymentMethod === 'cod' && autoArchiveRule === 'on_confirmed';

    const orderInsert = db
      .prepare(
        `INSERT INTO orders (
          order_ref, idempotency_key, cart_id, customer_id, customer_name, customer_phone, customer_email,
          delivery_address, city, notes, subtotal_cents, delivery_cents, discount_cents, total_cents,
          payment_method, payment_status, order_status, fulfillment_status, is_archived, archived_at,
          ip_address, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unfulfilled', ?, ?, ?, ?, ?)`
      )
      .run(
        orderRef,
        checkout.idempotencyKey,
        cartId,
        customerId,
        checkout.customerName,
        checkout.customerPhone,
        checkout.customerEmail ?? '',
        checkout.deliveryAddress,
        checkout.city,
        checkout.notes ?? '',
        totals.subtotalCents,
        totals.deliveryCents,
        totals.discountCents,
        totals.totalCents,
        checkout.paymentMethod,
        initialPaymentStatus,
        initialOrderStatus,
        shouldArchiveImmediately ? 1 : 0,
        shouldArchiveImmediately ? now : '',
        ipAddress,
        now,
        now
      );
    const orderId = Number(orderInsert.lastInsertRowid);

    const insertOrderItem = db.prepare(
      `INSERT INTO order_items (
        order_id, product_id, product_name, product_sku, variant_label,
        quantity, unit_price_cents, discount_cents, tax_cents, line_total_cents
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`
    );

    const updateProductStock = db.prepare(
      `UPDATE products
       SET stock_qty = MAX(0, stock_qty - ?),
           sold_qty = sold_qty + ?,
           updated_at = ?
       WHERE id = ?`
    );

    const insertMovement = db.prepare(
      `INSERT INTO inventory_movements (
        product_id, product_name, product_sku, movement_type, qty_delta, balance_after,
        reference, notes, actor, created_at
      ) VALUES (?, ?, ?, 'sale', ?, ?, ?, ?, 'customer_checkout', ?)`
    );

    for (const row of cartRows) {
      const lineTotal = row.price_cents * row.quantity;
      insertOrderItem.run(
        orderId,
        row.product_id,
        row.name,
        row.sku,
        row.variant_label,
        row.quantity,
        row.price_cents,
        lineTotal
      );
      updateProductStock.run(row.quantity, row.quantity, now, row.product_id);
      const newBalance = Math.max(0, row.stock_qty - row.quantity);
      insertMovement.run(
        row.product_id,
        row.name,
        row.sku,
        -row.quantity,
        newBalance,
        orderRef,
        `Consolidated checkout (${row.variant_label})`,
        now
      );
      evaluateProductAlert(row.product_id, 'customer_checkout');
    }

    const provider = checkout.paymentMethod === 'cod' ? 'cod_offline' : 'stripe_gateway';
    const paymentInsert = db
      .prepare(
        `INSERT INTO payments (
          payment_ref, order_id, order_ref, method, provider, provider_tx_id,
          amount_cents, status, reconciliation_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, '', ?, ?, 'unreconciled', ?, ?)`
      )
      .run(paymentRef, orderId, orderRef, checkout.paymentMethod, provider, totals.totalCents, initialPaymentStatus, now, now);

    syncCustomerRecordForOrder(orderId);
    db.prepare(`DELETE FROM cart_items WHERE cart_id = ?`).run(cartId);

    db.prepare(
      `INSERT INTO notifications (channel, recipient, subject, body, event_type, delivery_status, created_at)
       VALUES ('system', 'AMINA MALIK', ?, ?, 'new_order', 'recorded', ?)`
    ).run(
      `New Consolidated Order ${orderRef} ($${(totals.totalCents / 100).toFixed(2)})`,
      `Customer ${checkout.customerName} (${checkout.customerPhone}) placed ${cartRows.length} crochet line item(s) via ${checkout.paymentMethod.toUpperCase()}.`,
      now
    );

    logAudit('customer_checkout', 'order.created', 'order', orderRef, {
      orderId,
      itemCount: cartRows.length,
      totalCents: totals.totalCents,
      paymentMethod: checkout.paymentMethod,
    }, ipAddress);

    const order = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(orderId) as Record<string, unknown>;
    const items = db
      .prepare(`SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC`)
      .all(orderId) as Array<Record<string, unknown>>;
    const payment = db
      .prepare(`SELECT * FROM payments WHERE id = ?`)
      .get(Number(paymentInsert.lastInsertRowid)) as Record<string, unknown>;

    db.exec('COMMIT');
    return { order, items, payment, deduplicated: false };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

initSchema();
ensureAdminAndConfig();
seedOrUpgradeCrochetCatalog();
