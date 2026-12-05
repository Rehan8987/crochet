import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { NextFunction, Request, Response } from 'express';
import {
  db,
  DB_PATH,
  evaluateProductAlert,
  getStoreConfig,
  logAudit,
  syncCustomerRecordForOrder,
} from './db.js';
import {
  AvailabilityType,
  buildCsv,
  buildOtpAuthUri,
  computeAlertLevel,
  generateRecoveryCodes,
  generateReference,
  generateTotpSecret,
  OrderStatus,
  scryptHashPassword,
  verifyScryptPassword,
  verifyTotpCode,
} from './domain.js';
import { dispatchEmailNotification, getIntegrationStatus } from './services.js';

export interface AuthenticatedAdminRequest extends Request {
  admin?: {
    id: number;
    name: string;
    mustChangePassword: boolean;
  };
  clientIp?: string;
}

function parseListField(arrInput: unknown, textInput: unknown, fallback: string[] = []): string[] {
  if (Array.isArray(arrInput)) {
    const cleaned = arrInput.map((v) => String(v).trim()).filter(Boolean);
    return cleaned.length > 0 ? cleaned : fallback;
  }
  if (textInput !== undefined && textInput !== null) {
    const cleaned = String(textInput)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return cleaned.length > 0 ? cleaned : fallback;
  }
  return fallback;
}

export function createAdminRouter(
  requireAdmin: (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => void,
  uploadDir: string
): express.Router {
  const router = express.Router();
  router.use(requireAdmin);

  // 1. Overview & Live KPIs
  router.get('/overview', (_req, res) => {
    const totalCustomers = (db.prepare(`SELECT COUNT(DISTINCT customer_key) AS c FROM customer_records`).get() as { c: number }).c +
      (db.prepare(`SELECT COUNT(*) AS c FROM customers WHERE id NOT IN (SELECT COALESCE(customer_id, -1) FROM customer_records)`).get() as { c: number }).c;
    const totalOrders = (db.prepare(`SELECT COUNT(*) AS c FROM orders`).get() as { c: number }).c;
    const activeOrders = (db.prepare(`SELECT COUNT(*) AS c FROM orders WHERE is_archived = 0`).get() as { c: number }).c;
    const archivedOrders = (db.prepare(`SELECT COUNT(*) AS c FROM orders WHERE is_archived = 1`).get() as { c: number }).c;
    const totalSalesCents = (
      db.prepare(`SELECT COALESCE(SUM(total_cents), 0) AS s FROM orders WHERE order_status != 'cancelled'`).get() as { s: number }
    ).s;
    const confirmedPaymentsCents = (
      db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS s FROM payments WHERE status = 'paid'`).get() as { s: number }
    ).s;
    const pendingPaymentsCents = (
      db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS s FROM payments WHERE status = 'pending'`).get() as { s: number }
    ).s;
    const lowStockProducts = (
      db.prepare(`SELECT COUNT(*) AS c FROM products WHERE stock_qty > 0 AND stock_qty <= low_stock_threshold`).get() as { c: number }
    ).c;
    const outOfStockProducts = (
      db.prepare(`SELECT COUNT(*) AS c FROM products WHERE stock_qty <= 0`).get() as { c: number }
    ).c;
    const openComplaints = (
      db.prepare(`SELECT COUNT(*) AS c FROM tickets WHERE type = 'complaint' AND status IN ('open', 'in_progress')`).get() as { c: number }
    ).c;
    const openSupportTickets = (
      db.prepare(`SELECT COUNT(*) AS c FROM tickets WHERE type = 'support' AND status IN ('open', 'in_progress')`).get() as { c: number }
    ).c;
    const unreadAlerts = (
      db.prepare(`SELECT COUNT(*) AS c FROM inventory_alerts WHERE acknowledged = 0`).get() as { c: number }
    ).c;

    const recentActivity = db
      .prepare(`SELECT id, actor, action, entity_type, entity_id, details_json, created_at FROM audit_logs ORDER BY id DESC LIMIT 12`)
      .all();

    const recentOrders = db
      .prepare(`SELECT id, order_ref, customer_name, total_cents, payment_status, order_status, is_archived, created_at FROM orders ORDER BY id DESC LIMIT 6`)
      .all();

    res.json({
      adminName: 'AMINA MALIK',
      stats: {
        totalCustomers,
        totalOrders,
        activeOrders,
        archivedOrders,
        totalSalesCents,
        confirmedPaymentsCents,
        pendingPaymentsCents,
        lowStockProducts,
        outOfStockProducts,
        openComplaints,
        openSupportTickets,
        unreadAlerts,
      },
      recentActivity,
      recentOrders,
    });
  });

  // 2. Products CRUD
  router.get('/products', (_req, res) => {
    const products = db
      .prepare(
        `SELECT p.*, c.name AS category_name, d.name AS design_name
         FROM products p
         LEFT JOIN categories c ON c.id = p.category_id
         LEFT JOIN product_designs d ON d.id = p.design_id
         ORDER BY p.display_order ASC, p.id DESC`
      )
      .all();
    res.json({ products });
  });

  router.post('/products', (req: AuthenticatedAdminRequest, res) => {
    const body = req.body ?? {};
    const name = String(body.name ?? '').trim();
    const sku = String(body.sku ?? '').trim() || generateReference('SKU');
    const description = String(body.description ?? '').trim();
    const priceCents = Math.round(Number(body.priceCents ?? 0));
    const compareAtPriceCents =
      body.compareAtPriceCents !== null && body.compareAtPriceCents !== undefined && body.compareAtPriceCents !== ''
        ? Math.round(Number(body.compareAtPriceCents))
        : null;
    const discountPercent = Math.max(0, Math.min(95, Math.round(Number(body.discountPercent ?? 0))));
    const stockQty = Math.max(0, Math.floor(Number(body.stockQty ?? 0)));
    const lowStockThreshold = Math.max(0, Math.floor(Number(body.lowStockThreshold ?? 10)));
    const categoryId = body.categoryId ? Number(body.categoryId) : null;
    const designId = body.designId ? Number(body.designId) : null;
    const isAvailable = body.isAvailable === false ? 0 : 1;
    const isPublished = body.isPublished === false ? 0 : 1;
    const isFeatured = body.isFeatured ? 1 : 0;
    const displayOrder = Math.floor(Number(body.displayOrder ?? 0));
    const imageUrl = String(body.imageUrl ?? '').trim();
    const variants = parseListField(body.variants, body.variantsText, ['Standard']);
    const colors = parseListField(body.colors, body.colorsText, []);
    const sizes = parseListField(body.sizes, body.sizesText, []);
    const gallery = parseListField(body.gallery, body.galleryText, imageUrl ? [imageUrl] : []);
    const materials = String(body.materials ?? '').trim();
    const dimensions = String(body.dimensions ?? '').trim();
    const careInstructions = String(body.careInstructions ?? '').trim();
    const rawAvailability = String(body.availabilityType ?? 'ready_made').trim();
    const availabilityType: AvailabilityType =
      rawAvailability === 'made_to_order' || rawAvailability === 'customizable' ? rawAvailability : 'ready_made';
    const preparationTime =
      String(body.preparationTime ?? '').trim() ||
      (availabilityType === 'made_to_order'
        ? 'Made to order · 5–7 business days lead time'
        : availabilityType === 'customizable'
          ? 'Custom finish · 2–4 business days lead time'
          : 'Ready to ship · Dispatches in 1–2 business days');

    if (!name || priceCents < 0 || Number.isNaN(priceCents)) {
      res.status(400).json({ error: 'Valid product name and non-negative price are required.' });
      return;
    }

    const slugBase = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const slug = `${slugBase}-${Date.now().toString(36)}`;
    const now = new Date().toISOString();

    try {
      db.exec('BEGIN IMMEDIATE');
      const result = db
        .prepare(
          `INSERT INTO products (
            sku, name, slug, description, category_id, design_id,
            price_cents, compare_at_price_cents, discount_percent,
            stock_qty, reserved_qty, sold_qty, restocked_qty, damaged_qty, low_stock_threshold,
            is_available, is_published, is_featured, display_order, image_url, variants_json,
            materials, dimensions, colors_json, sizes_json, care_instructions,
            availability_type, preparation_time, gallery_json,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          sku,
          name,
          slug,
          description,
          categoryId,
          designId,
          priceCents,
          compareAtPriceCents,
          discountPercent,
          stockQty,
          stockQty,
          lowStockThreshold,
          isAvailable,
          isPublished,
          isFeatured,
          displayOrder,
          imageUrl,
          JSON.stringify(variants),
          materials,
          dimensions,
          JSON.stringify(colors),
          JSON.stringify(sizes),
          careInstructions,
          availabilityType,
          preparationTime,
          JSON.stringify(gallery),
          now,
          now
        );
      const productId = Number(result.lastInsertRowid);
      if (stockQty > 0) {
        db.prepare(
          `INSERT INTO inventory_movements (product_id, product_name, product_sku, movement_type, qty_delta, balance_after, reference, notes, actor, created_at)
           VALUES (?, ?, ?, 'restock', ?, ?, 'NEW-PRODUCT', 'Initial product stock added by AMINA MALIK', 'AMINA MALIK', ?)`
        ).run(productId, name, sku, stockQty, stockQty, now);
      }
      evaluateProductAlert(productId, 'AMINA MALIK');
      logAudit('AMINA MALIK', 'product.created', 'product', productId, { sku, name, priceCents, stockQty }, req.clientIp);
      db.exec('COMMIT');

      const product = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId);
      res.status(201).json({ product });
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create product.' });
    }
  });

  router.put('/products/:id', (req: AuthenticatedAdminRequest, res) => {
    const productId = Number(req.params.id);
    const existing = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }

    const body = req.body ?? {};
    const name = body.name !== undefined ? String(body.name).trim() : String(existing.name);
    const sku = body.sku !== undefined ? String(body.sku).trim() : String(existing.sku);
    const description = body.description !== undefined ? String(body.description).trim() : String(existing.description);
    const priceCents =
      body.priceCents !== undefined ? Math.max(0, Math.round(Number(body.priceCents))) : Number(existing.price_cents);
    const compareAtPriceCents =
      body.compareAtPriceCents !== undefined
        ? body.compareAtPriceCents === null || body.compareAtPriceCents === ''
          ? null
          : Math.round(Number(body.compareAtPriceCents))
        : (existing.compare_at_price_cents as number | null);
    const discountPercent =
      body.discountPercent !== undefined
        ? Math.max(0, Math.min(95, Math.round(Number(body.discountPercent))))
        : Number(existing.discount_percent);
    const lowStockThreshold =
      body.lowStockThreshold !== undefined
        ? Math.max(0, Math.floor(Number(body.lowStockThreshold)))
        : Number(existing.low_stock_threshold);
    const categoryId = body.categoryId !== undefined ? (body.categoryId ? Number(body.categoryId) : null) : existing.category_id;
    const designId = body.designId !== undefined ? (body.designId ? Number(body.designId) : null) : existing.design_id;
    const isAvailable = body.isAvailable !== undefined ? (body.isAvailable ? 1 : 0) : Number(existing.is_available);
    const isPublished = body.isPublished !== undefined ? (body.isPublished ? 1 : 0) : Number(existing.is_published);
    const isFeatured = body.isFeatured !== undefined ? (body.isFeatured ? 1 : 0) : Number(existing.is_featured);
    const displayOrder = body.displayOrder !== undefined ? Math.floor(Number(body.displayOrder)) : Number(existing.display_order);
    const imageUrl = body.imageUrl !== undefined ? String(body.imageUrl).trim() : String(existing.image_url);
    const variantsJson =
      body.variants !== undefined || body.variantsText !== undefined
        ? JSON.stringify(parseListField(body.variants, body.variantsText, ['Standard']))
        : String(existing.variants_json);
    const materials = body.materials !== undefined ? String(body.materials).trim() : String(existing.materials ?? '');
    const dimensions = body.dimensions !== undefined ? String(body.dimensions).trim() : String(existing.dimensions ?? '');
    const colorsJson =
      body.colors !== undefined || body.colorsText !== undefined
        ? JSON.stringify(parseListField(body.colors, body.colorsText, []))
        : String(existing.colors_json ?? '[]');
    const sizesJson =
      body.sizes !== undefined || body.sizesText !== undefined
        ? JSON.stringify(parseListField(body.sizes, body.sizesText, []))
        : String(existing.sizes_json ?? '[]');
    const careInstructions =
      body.careInstructions !== undefined ? String(body.careInstructions).trim() : String(existing.care_instructions ?? '');
    const rawAvail =
      body.availabilityType !== undefined ? String(body.availabilityType).trim() : String(existing.availability_type ?? 'ready_made');
    const availabilityType: AvailabilityType =
      rawAvail === 'made_to_order' || rawAvail === 'customizable' ? rawAvail : 'ready_made';
    const preparationTime =
      body.preparationTime !== undefined ? String(body.preparationTime).trim() : String(existing.preparation_time ?? '');
    const galleryJson =
      body.gallery !== undefined || body.galleryText !== undefined
        ? JSON.stringify(parseListField(body.gallery, body.galleryText, imageUrl ? [imageUrl] : []))
        : String(existing.gallery_json ?? '[]');

    if (!name) {
      res.status(400).json({ error: 'Product name cannot be empty.' });
      return;
    }

    const now = new Date().toISOString();
    try {
      db.prepare(
        `UPDATE products
         SET sku = ?, name = ?, description = ?, category_id = ?, design_id = ?,
             price_cents = ?, compare_at_price_cents = ?, discount_percent = ?,
             low_stock_threshold = ?, is_available = ?, is_published = ?, is_featured = ?,
             display_order = ?, image_url = ?, variants_json = ?,
             materials = ?, dimensions = ?, colors_json = ?, sizes_json = ?,
             care_instructions = ?, availability_type = ?, preparation_time = ?, gallery_json = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(
        sku,
        name,
        description,
        categoryId as number | null,
        designId as number | null,
        priceCents,
        compareAtPriceCents,
        discountPercent,
        lowStockThreshold,
        isAvailable,
        isPublished,
        isFeatured,
        displayOrder,
        imageUrl,
        variantsJson,
        materials,
        dimensions,
        colorsJson,
        sizesJson,
        careInstructions,
        availabilityType,
        preparationTime,
        galleryJson,
        now,
        productId
      );
      evaluateProductAlert(productId, 'AMINA MALIK');
      logAudit('AMINA MALIK', 'product.updated', 'product', productId, {
        name,
        priceCents,
        isPublished: Boolean(isPublished),
        isAvailable: Boolean(isAvailable),
      }, req.clientIp);
      const updated = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId);
      res.json({ product: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update product.' });
    }
  });

  router.delete('/products/:id', (req: AuthenticatedAdminRequest, res) => {
    const productId = Number(req.params.id);
    const existing = db.prepare(`SELECT id, sku, name FROM products WHERE id = ?`).get(productId) as
      | { id: number; sku: string; name: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    // Historical order_items use ON DELETE SET NULL and preserve product_name/sku/unit_price_cents snapshots!
    db.prepare(`DELETE FROM products WHERE id = ?`).run(productId);
    logAudit('AMINA MALIK', 'product.deleted', 'product', productId, { sku: existing.sku, name: existing.name }, req.clientIp);
    res.json({ deleted: true, id: productId });
  });

  // 3. Product Categories
  router.get('/categories', (_req, res) => {
    const categories = db
      .prepare(
        `SELECT c.*, COUNT(p.id) AS product_count
         FROM categories c
         LEFT JOIN products p ON p.category_id = c.id
         GROUP BY c.id
         ORDER BY c.display_order ASC, c.id ASC`
      )
      .all();
    res.json({ categories });
  });

  router.post('/categories', (req: AuthenticatedAdminRequest, res) => {
    const name = String(req.body?.name ?? '').trim();
    const description = String(req.body?.description ?? '').trim();
    const displayOrder = Math.floor(Number(req.body?.displayOrder ?? 0));
    if (!name) {
      res.status(400).json({ error: 'Category name is required.' });
      return;
    }
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const now = new Date().toISOString();
    try {
      const r = db
        .prepare(`INSERT INTO categories (name, slug, description, display_order, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run(name, `${slug}-${Date.now().toString(36).slice(-3)}`, description, displayOrder, now);
      logAudit('AMINA MALIK', 'category.created', 'category', Number(r.lastInsertRowid), { name }, req.clientIp);
      res.status(201).json({ category: db.prepare(`SELECT * FROM categories WHERE id = ?`).get(Number(r.lastInsertRowid)) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create category.' });
    }
  });

  router.delete('/categories/:id', (req: AuthenticatedAdminRequest, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare(`SELECT id, name FROM categories WHERE id = ?`).get(id) as { id: number; name: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Category not found.' });
      return;
    }
    db.prepare(`DELETE FROM categories WHERE id = ?`).run(id);
    logAudit('AMINA MALIK', 'category.deleted', 'category', id, { name: existing.name }, req.clientIp);
    res.json({ deleted: true });
  });

  // 4. Product Designs
  router.get('/designs', (_req, res) => {
    const designs = db
      .prepare(
        `SELECT d.*, COUNT(p.id) AS product_count
         FROM product_designs d
         LEFT JOIN products p ON p.design_id = d.id
         GROUP BY d.id
         ORDER BY d.id DESC`
      )
      .all();
    res.json({ designs });
  });

  router.post('/designs', (req: AuthenticatedAdminRequest, res) => {
    const name = String(req.body?.name ?? '').trim();
    const code = String(req.body?.code ?? '').trim() || generateReference('DSN');
    const description = String(req.body?.description ?? '').trim();
    const fileUrl = String(req.body?.fileUrl ?? '').trim();
    if (!name) {
      res.status(400).json({ error: 'Design name is required.' });
      return;
    }
    const now = new Date().toISOString();
    try {
      const r = db
        .prepare(`INSERT INTO product_designs (name, code, description, file_url, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run(name, code, description, fileUrl, now);
      logAudit('AMINA MALIK', 'design.created', 'product_design', Number(r.lastInsertRowid), { name, code }, req.clientIp);
      res.status(201).json({ design: db.prepare(`SELECT * FROM product_designs WHERE id = ?`).get(Number(r.lastInsertRowid)) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create product design.' });
    }
  });

  router.delete('/designs/:id', (req: AuthenticatedAdminRequest, res) => {
    const id = Number(req.params.id);
    db.prepare(`DELETE FROM product_designs WHERE id = ?`).run(id);
    logAudit('AMINA MALIK', 'design.deleted', 'product_design', id, {}, req.clientIp);
    res.json({ deleted: true });
  });

  // 5. Customers Directory
  router.get('/customers', (_req, res) => {
    const directory = db
      .prepare(
        `SELECT
           customer_key,
           MAX(customer_name) AS customer_name,
           MAX(phone) AS phone,
           MAX(email) AS email,
           MAX(city) AS city,
           MAX(delivery_address) AS delivery_address,
           COUNT(order_id) AS total_orders,
           COALESCE(SUM(final_amount_cents), 0) AS total_spent_cents,
           MAX(order_date) AS last_order_date
         FROM customer_records
         GROUP BY customer_key
         ORDER BY last_order_date DESC`
      )
      .all() as Array<Record<string, unknown>>;

    const ticketCounts = db
      .prepare(`SELECT customer_phone, COUNT(*) AS c FROM tickets GROUP BY customer_phone`)
      .all() as Array<{ customer_phone: string; c: number }>;
    const ticketMap = new Map(ticketCounts.map((t) => [t.customer_phone, t.c]));

    const enriched = directory.map((c) => ({
      ...c,
      complaint_count: ticketMap.get(String(c.phone)) ?? 0,
    }));

    res.json({ customers: enriched });
  });

  // 6 & 7. Active & Archived Orders
  router.get('/orders', (req, res) => {
    const archivedParam = req.query.archived;
    const search = String(req.query.search ?? '').trim().toLowerCase();
    const statusFilter = String(req.query.status ?? '').trim();

    let sql = `SELECT * FROM orders WHERE 1=1`;
    const params: (string | number)[] = [];
    if (archivedParam === 'true' || archivedParam === '1') {
      sql += ` AND is_archived = 1`;
    } else if (archivedParam === 'false' || archivedParam === '0') {
      sql += ` AND is_archived = 0`;
    }
    if (statusFilter) {
      sql += ` AND order_status = ?`;
      params.push(statusFilter);
    }
    if (search) {
      sql += ` AND (LOWER(order_ref) LIKE ? OR LOWER(customer_name) LIKE ? OR LOWER(customer_phone) LIKE ? OR LOWER(customer_email) LIKE ?)`;
      const pat = `%${search}%`;
      params.push(pat, pat, pat, pat);
    }
    sql += ` ORDER BY id DESC`;

    const orders = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    const itemsStmt = db.prepare(`SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC`);
    const payStmt = db.prepare(`SELECT * FROM payments WHERE order_id = ? LIMIT 1`);

    const enriched = orders.map((o) => ({
      ...o,
      items: itemsStmt.all(Number(o.id)),
      payment: payStmt.get(Number(o.id)) ?? null,
    }));
    res.json({ orders: enriched });
  });

  router.patch('/orders/:id/status', async (req: AuthenticatedAdminRequest, res) => {
    const orderId = Number(req.params.id);
    const nextStatus = String(req.body?.orderStatus ?? '').trim() as OrderStatus;
    const validStatuses: OrderStatus[] = [
      'pending',
      'confirmed',
      'processing',
      'shipped',
      'delivered',
      'cancelled',
      'returned',
    ];
    if (!validStatuses.includes(nextStatus)) {
      res.status(400).json({ error: 'Invalid order status.' });
      return;
    }

    const existing = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(orderId) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }

    const now = new Date().toISOString();
    const config = getStoreConfig();
    const autoArchiveRule = config.auto_archive_rule ?? 'on_delivered';
    const shouldAutoArchive =
      (autoArchiveRule === 'on_delivered' && nextStatus === 'delivered') ||
      (autoArchiveRule === 'on_confirmed' && nextStatus === 'confirmed');

    const fulfillmentMap: Record<OrderStatus, string> = {
      pending: 'unfulfilled',
      confirmed: 'unfulfilled',
      processing: 'packed',
      shipped: 'in_transit',
      delivered: 'fulfilled',
      cancelled: 'cancelled',
      returned: 'returned',
    };

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `UPDATE orders
         SET order_status = ?,
             fulfillment_status = ?,
             is_archived = CASE WHEN ? = 1 THEN 1 ELSE is_archived END,
             archived_at = CASE WHEN ? = 1 AND is_archived = 0 THEN ? ELSE archived_at END,
             updated_at = ?
         WHERE id = ?`
      ).run(
        nextStatus,
        fulfillmentMap[nextStatus],
        shouldAutoArchive ? 1 : 0,
        shouldAutoArchive ? 1 : 0,
        now,
        now,
        orderId
      );

      // Restore inventory if cancelled or returned from a non-cancelled/non-returned status
      const prevStatus = String(existing.order_status);
      if (
        (nextStatus === 'cancelled' || nextStatus === 'returned') &&
        prevStatus !== 'cancelled' &&
        prevStatus !== 'returned'
      ) {
        const items = db.prepare(`SELECT product_id, product_name, product_sku, quantity FROM order_items WHERE order_id = ?`).all(orderId) as Array<{
          product_id: number | null;
          product_name: string;
          product_sku: string;
          quantity: number;
        }>;
        for (const item of items) {
          if (item.product_id) {
            db.prepare(
              `UPDATE products SET stock_qty = stock_qty + ?, sold_qty = MAX(0, sold_qty - ?), updated_at = ? WHERE id = ?`
            ).run(item.quantity, item.quantity, now, item.product_id);
            const p = db.prepare(`SELECT stock_qty FROM products WHERE id = ?`).get(item.product_id) as { stock_qty: number } | undefined;
            db.prepare(
              `INSERT INTO inventory_movements (product_id, product_name, product_sku, movement_type, qty_delta, balance_after, reference, notes, actor, created_at)
               VALUES (?, ?, ?, 'return', ?, ?, ?, ?, 'AMINA MALIK', ?)`
            ).run(
              item.product_id,
              item.product_name,
              item.product_sku,
              item.quantity,
              p?.stock_qty ?? 0,
              String(existing.order_ref),
              `Stock restored on order ${nextStatus}`,
              now
            );
            evaluateProductAlert(item.product_id, 'AMINA MALIK');
          }
        }
      }

      syncCustomerRecordForOrder(orderId);
      logAudit(
        'AMINA MALIK',
        'order.status_updated',
        'order',
        String(existing.order_ref),
        { previousStatus: prevStatus, nextStatus, autoArchived: shouldAutoArchive },
        req.clientIp
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update order status.' });
      return;
    }

    if (existing.customer_email) {
      void dispatchEmailNotification({
        recipient: String(existing.customer_email),
        subject: `Order ${existing.order_ref} status update: ${nextStatus.toUpperCase()}`,
        body: `Hello ${existing.customer_name},\n\nYour order ${existing.order_ref} is now ${nextStatus.toUpperCase()}.\n\nMaison Apex`,
        eventType: 'order_status',
      });
    }

    res.json({ order: db.prepare(`SELECT * FROM orders WHERE id = ?`).get(orderId) });
  });

  router.post('/orders/:id/archive', (req: AuthenticatedAdminRequest, res) => {
    const orderId = Number(req.params.id);
    const existing = db.prepare(`SELECT id, order_ref FROM orders WHERE id = ?`).get(orderId) as
      | { id: number; order_ref: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(`UPDATE orders SET is_archived = 1, archived_at = ?, updated_at = ? WHERE id = ?`).run(now, now, orderId);
    logAudit('AMINA MALIK', 'order.archived', 'order', existing.order_ref, {}, req.clientIp);
    res.json({ archived: true });
  });

  router.post('/orders/:id/unarchive', (req: AuthenticatedAdminRequest, res) => {
    const orderId = Number(req.params.id);
    const existing = db.prepare(`SELECT id, order_ref FROM orders WHERE id = ?`).get(orderId) as
      | { id: number; order_ref: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(`UPDATE orders SET is_archived = 0, archived_at = '', updated_at = ? WHERE id = ?`).run(now, orderId);
    logAudit('AMINA MALIK', 'order.unarchived', 'order', existing.order_ref, {}, req.clientIp);
    res.json({ archived: false });
  });

  // 8. Payments & Refunds
  router.get('/payments', (_req, res) => {
    const payments = db
      .prepare(
        `SELECT p.*, o.customer_name, o.customer_phone, o.order_status
         FROM payments p
         JOIN orders o ON o.id = p.order_id
         ORDER BY p.id DESC`
      )
      .all();
    const refunds = db.prepare(`SELECT * FROM refunds ORDER BY id DESC`).all();
    res.json({ payments, refunds });
  });

  router.post('/payments/:id/verify-cod', async (req: AuthenticatedAdminRequest, res) => {
    const paymentId = Number(req.params.id);
    const payment = db.prepare(`SELECT * FROM payments WHERE id = ?`).get(paymentId) as Record<string, unknown> | undefined;
    if (!payment) {
      res.status(404).json({ error: 'Payment not found.' });
      return;
    }
    const txRef = String(req.body?.receiptRef ?? '').trim() || `COD-VER-${Date.now().toString().slice(-6)}`;
    const now = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `UPDATE payments SET status = 'paid', reconciliation_status = 'reconciled', provider_tx_id = ?, verified_by = 'AMINA MALIK', verified_at = ?, updated_at = ? WHERE id = ?`
      ).run(txRef, now, now, paymentId);
      db.prepare(`UPDATE orders SET payment_status = 'paid', updated_at = ? WHERE id = ?`).run(now, Number(payment.order_id));
      syncCustomerRecordForOrder(Number(payment.order_id));
      logAudit('AMINA MALIK', 'payment.cod_verified', 'payment', String(payment.payment_ref), { txRef }, req.clientIp);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: 'Failed to verify payment.' });
      return;
    }

    const order = db.prepare(`SELECT customer_email, customer_name, order_ref FROM orders WHERE id = ?`).get(Number(payment.order_id)) as {
      customer_email: string;
      customer_name: string;
      order_ref: string;
    };
    if (order?.customer_email) {
      void dispatchEmailNotification({
        recipient: order.customer_email,
        subject: `Payment confirmed for Order ${order.order_ref}`,
        body: `Hello ${order.customer_name},\n\nPayment (${payment.payment_ref}) for order ${order.order_ref} has been verified.\n\nMaison Apex`,
        eventType: 'payment_confirmed',
      });
    }

    res.json({ payment: db.prepare(`SELECT * FROM payments WHERE id = ?`).get(paymentId) });
  });

  router.post('/payments/:id/refund', (req: AuthenticatedAdminRequest, res) => {
    const paymentId = Number(req.params.id);
    const reason = String(req.body?.reason ?? '').trim() || 'Administrator refund';
    const payment = db.prepare(`SELECT * FROM payments WHERE id = ?`).get(paymentId) as Record<string, unknown> | undefined;
    if (!payment) {
      res.status(404).json({ error: 'Payment not found.' });
      return;
    }
    if (payment.status !== 'paid') {
      res.status(400).json({ error: 'Only paid transactions can be refunded.' });
      return;
    }
    const refundRef = generateReference('RFD');
    const now = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `INSERT INTO refunds (refund_ref, payment_id, order_id, amount_cents, reason, status, processed_by, created_at)
         VALUES (?, ?, ?, ?, ?, 'processed', 'AMINA MALIK', ?)`
      ).run(refundRef, paymentId, Number(payment.order_id), Number(payment.amount_cents), reason, now);
      db.prepare(`UPDATE payments SET status = 'refunded', reconciliation_status = 'reconciled', updated_at = ? WHERE id = ?`).run(
        now,
        paymentId
      );
      db.prepare(`UPDATE orders SET payment_status = 'refunded', updated_at = ? WHERE id = ?`).run(now, Number(payment.order_id));
      syncCustomerRecordForOrder(Number(payment.order_id));
      logAudit('AMINA MALIK', 'payment.refunded', 'payment', String(payment.payment_ref), { refundRef, reason }, req.clientIp);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: 'Failed to process refund record.' });
      return;
    }
    res.json({ refunded: true, refundRef });
  });

  // 9 & 10. Inventory & Alerts
  router.get('/inventory', (_req, res) => {
    const items = db
      .prepare(
        `SELECT id, sku, name, stock_qty, reserved_qty, sold_qty, restocked_qty, damaged_qty, low_stock_threshold, is_available, is_published, availability_type
         FROM products ORDER BY stock_qty ASC, name ASC`
      )
      .all() as Array<Record<string, unknown>>;
    const enriched = items.map((item) => ({
      ...item,
      alert_level: computeAlertLevel(
        Number(item.stock_qty),
        Number(item.low_stock_threshold),
        (item.availability_type as AvailabilityType) ?? 'ready_made'
      ),
    }));
    const movements = db.prepare(`SELECT * FROM inventory_movements ORDER BY id DESC LIMIT 50`).all();
    res.json({ inventory: enriched, movements });
  });

  router.post('/inventory/:productId/adjust', (req: AuthenticatedAdminRequest, res) => {
    const productId = Number(req.params.productId);
    const movementType = String(req.body?.movementType ?? 'adjustment') as 'restock' | 'adjustment' | 'damage';
    const qtyDelta = Math.trunc(Number(req.body?.qtyDelta ?? 0));
    const notes = String(req.body?.notes ?? '').trim();

    if (!['restock', 'adjustment', 'damage'].includes(movementType) || qtyDelta === 0 || Number.isNaN(qtyDelta)) {
      res.status(400).json({ error: 'Valid movement type and non-zero integer quantity delta are required.' });
      return;
    }

    const product = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId) as Record<string, unknown> | undefined;
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }

    const effectiveDelta = movementType === 'damage' ? -Math.abs(qtyDelta) : qtyDelta;
    const allowNegative = getStoreConfig().allow_negative_stock === 'true';
    const nextStock = Number(product.stock_qty) + effectiveDelta;
    if (!allowNegative && nextStock < 0) {
      res.status(400).json({ error: `Adjustment would result in negative stock (${nextStock}).` });
      return;
    }

    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `UPDATE products
         SET stock_qty = ?,
             restocked_qty = restocked_qty + ?,
             damaged_qty = damaged_qty + ?,
             updated_at = ?
         WHERE id = ?`
      ).run(
        nextStock,
        movementType === 'restock' && effectiveDelta > 0 ? effectiveDelta : 0,
        movementType === 'damage' ? Math.abs(effectiveDelta) : 0,
        now,
        productId
      );
      db.prepare(
        `INSERT INTO inventory_movements (product_id, product_name, product_sku, movement_type, qty_delta, balance_after, reference, notes, actor, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'AMINA MALIK', ?)`
      ).run(
        productId,
        String(product.name),
        String(product.sku),
        movementType,
        effectiveDelta,
        nextStock,
        generateReference('INV'),
        notes || `${movementType} by AMINA MALIK`,
        now
      );
      evaluateProductAlert(productId, 'AMINA MALIK');
      logAudit('AMINA MALIK', 'inventory.adjusted', 'product', productId, { movementType, effectiveDelta, nextStock }, req.clientIp);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: 'Failed to update inventory.' });
      return;
    }
    res.json({ stockQty: nextStock });
  });

  router.patch('/inventory/:productId/threshold', (req: AuthenticatedAdminRequest, res) => {
    const productId = Number(req.params.productId);
    const threshold = Math.max(0, Math.floor(Number(req.body?.lowStockThreshold ?? 10)));
    const product = db.prepare(`SELECT id FROM products WHERE id = ?`).get(productId);
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    db.prepare(`UPDATE products SET low_stock_threshold = ?, updated_at = ? WHERE id = ?`).run(
      threshold,
      new Date().toISOString(),
      productId
    );
    evaluateProductAlert(productId, 'AMINA MALIK');
    logAudit('AMINA MALIK', 'inventory.threshold_updated', 'product', productId, { lowStockThreshold: threshold }, req.clientIp);
    res.json({ lowStockThreshold: threshold });
  });

  router.get('/alerts', (_req, res) => {
    const alerts = db.prepare(`SELECT * FROM inventory_alerts ORDER BY acknowledged ASC, id DESC`).all();
    res.json({ alerts });
  });

  router.post('/alerts/:id/acknowledge', (req: AuthenticatedAdminRequest, res) => {
    const alertId = Number(req.params.id);
    const now = new Date().toISOString();
    db.prepare(`UPDATE inventory_alerts SET acknowledged = 1, acknowledged_by = 'AMINA MALIK', acknowledged_at = ? WHERE id = ?`).run(
      now,
      alertId
    );
    logAudit('AMINA MALIK', 'inventory_alert.acknowledged', 'inventory_alert', alertId, {}, req.clientIp);
    res.json({ acknowledged: true });
  });

  // 11 & 12. Complaints & Support Tickets
  router.get('/tickets', (req, res) => {
    const type = String(req.query.type ?? '').trim();
    let sql = `SELECT * FROM tickets`;
    const params: string[] = [];
    if (type === 'complaint' || type === 'support') {
      sql += ` WHERE type = ?`;
      params.push(type);
    }
    sql += ` ORDER BY id DESC`;
    const tickets = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    const msgStmt = db.prepare(`SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY id ASC`);
    res.json({
      tickets: tickets.map((t) => ({
        ...t,
        messages: msgStmt.all(Number(t.id)),
      })),
    });
  });

  router.post('/tickets/:id/respond', async (req: AuthenticatedAdminRequest, res) => {
    const ticketId = Number(req.params.id);
    const message = String(req.body?.message ?? '').trim();
    const status = req.body?.status ? String(req.body.status).trim() : undefined;
    const resolutionNotes = req.body?.resolutionNotes !== undefined ? String(req.body.resolutionNotes).trim() : undefined;

    const ticket = db.prepare(`SELECT * FROM tickets WHERE id = ?`).get(ticketId) as Record<string, unknown> | undefined;
    if (!ticket) {
      res.status(404).json({ error: 'Ticket not found.' });
      return;
    }
    if (!message && !status && resolutionNotes === undefined) {
      res.status(400).json({ error: 'Provide a response message or status update.' });
      return;
    }

    const now = new Date().toISOString();
    const nextStatus = status && ['open', 'in_progress', 'resolved', 'closed'].includes(status) ? status : String(ticket.status);

    db.exec('BEGIN IMMEDIATE');
    try {
      if (message) {
        db.prepare(
          `INSERT INTO ticket_messages (ticket_id, sender_role, sender_name, message, created_at)
           VALUES (?, 'admin', 'AMINA MALIK', ?, ?)`
        ).run(ticketId, message, now);
      }
      db.prepare(
        `UPDATE tickets
         SET status = ?,
             resolution_notes = COALESCE(?, resolution_notes),
             resolved_at = CASE WHEN ? IN ('resolved', 'closed') AND resolved_at = '' THEN ? ELSE resolved_at END,
             updated_at = ?
         WHERE id = ?`
      ).run(nextStatus, resolutionNotes ?? null, nextStatus, now, now, ticketId);

      logAudit('AMINA MALIK', 'ticket.updated', 'ticket', String(ticket.ticket_ref), { nextStatus }, req.clientIp);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: 'Failed to update ticket.' });
      return;
    }

    if (ticket.customer_email) {
      void dispatchEmailNotification({
        recipient: String(ticket.customer_email),
        subject: `Update on Ticket ${ticket.ticket_ref}: ${nextStatus.toUpperCase()}`,
        body: `Hello ${ticket.customer_name},\n\nAMINA MALIK responded to your ticket ${ticket.ticket_ref}:\n${message || resolutionNotes || 'Status updated.'}\n\nMaison Apex Support`,
        eventType: 'ticket_update',
      });
    }

    res.json({ updated: true });
  });

  // 13. Automated Customer Records File
  router.get('/customer-records', (req, res) => {
    const search = String(req.query.search ?? '').trim().toLowerCase();
    const from = String(req.query.from ?? '').trim();
    const to = String(req.query.to ?? '').trim();

    let sql = `SELECT * FROM customer_records WHERE 1=1`;
    const params: string[] = [];
    if (search) {
      sql += ` AND (LOWER(customer_name) LIKE ? OR LOWER(phone) LIKE ? OR LOWER(order_ref) LIKE ? OR LOWER(email) LIKE ?)`;
      const pat = `%${search}%`;
      params.push(pat, pat, pat, pat);
    }
    if (from) {
      sql += ` AND order_date >= ?`;
      params.push(from);
    }
    if (to) {
      sql += ` AND order_date <= ?`;
      params.push(`${to}T23:59:59.999Z`);
    }
    sql += ` ORDER BY order_date DESC, id DESC`;

    const records = db.prepare(sql).all(...params);
    res.json({ records });
  });

  router.get('/customer-records/export', (req, res) => {
    const search = String(req.query.search ?? '').trim().toLowerCase();
    let sql = `SELECT * FROM customer_records WHERE 1=1`;
    const params: string[] = [];
    if (search) {
      sql += ` AND (LOWER(customer_name) LIKE ? OR LOWER(phone) LIKE ? OR LOWER(order_ref) LIKE ?)`;
      const pat = `%${search}%`;
      params.push(pat, pat, pat);
    }
    sql += ` ORDER BY order_date DESC, id DESC`;
    const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;

    const headers = [
      'Order Reference',
      'Order Date',
      'Customer Name',
      'Phone',
      'Email',
      'Delivery Address',
      'City',
      'Ordered Products',
      'Quantities',
      'Variants',
      'Unit Prices',
      'Subtotal',
      'Delivery Charges',
      'Discounts',
      'Final Amount',
      'Payment Method',
      'Payment Status',
      'Order Status',
      'Customer Notes',
    ];

    const data = rows.map((r) => [
      r.order_ref,
      r.order_date,
      r.customer_name,
      r.phone,
      r.email,
      r.delivery_address,
      r.city,
      r.products_summary,
      r.quantities_summary,
      r.variants_summary,
      r.unit_prices_summary,
      (Number(r.subtotal_cents) / 100).toFixed(2),
      (Number(r.delivery_cents) / 100).toFixed(2),
      (Number(r.discount_cents) / 100).toFixed(2),
      (Number(r.final_amount_cents) / 100).toFixed(2),
      r.payment_method,
      r.payment_status,
      r.order_status,
      r.notes,
    ]);

    const csv = buildCsv(headers, data);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="maison-apex-customer-records.csv"');
    res.send(csv);
  });

  // 14. Automated Enterprise Reports
  function buildReportData(category: string, period: string, from: string, to: string, search: string) {
    const now = new Date();
    let startIso = '';
    let endIso = '';

    if (period === 'daily') {
      startIso = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
    } else if (period === 'weekly') {
      startIso = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
    } else if (period === 'monthly') {
      startIso = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
    } else if (period === 'custom') {
      if (from) startIso = from;
      if (to) endIso = `${to}T23:59:59.999Z`;
    }

    const q = search.trim().toLowerCase();

    if (category === 'customers') {
      let sql = `SELECT customer_key, MAX(customer_name) AS customer_name, MAX(phone) AS phone, MAX(email) AS email,
                        MAX(city) AS city, COUNT(order_id) AS total_orders, SUM(final_amount_cents) AS total_spent_cents,
                        MAX(order_date) AS last_order_date
                 FROM customer_records WHERE 1=1`;
      const params: string[] = [];
      if (startIso) {
        sql += ` AND order_date >= ?`;
        params.push(startIso);
      }
      if (endIso) {
        sql += ` AND order_date <= ?`;
        params.push(endIso);
      }
      sql += ` GROUP BY customer_key ORDER BY total_spent_cents DESC`;
      let rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
      if (q) {
        rows = rows.filter(
          (r) =>
            String(r.customer_name).toLowerCase().includes(q) ||
            String(r.phone).toLowerCase().includes(q) ||
            String(r.email).toLowerCase().includes(q)
        );
      }
      return {
        headers: ['Customer Name', 'Phone', 'Email', 'City', 'Total Orders', 'Total Spent ($)', 'Last Order Date'],
        rows: rows.map((r) => [
          r.customer_name,
          r.phone,
          r.email,
          r.city,
          r.total_orders,
          (Number(r.total_spent_cents) / 100).toFixed(2),
          r.last_order_date,
        ]),
        raw: rows,
      };
    }

    if (category === 'payments') {
      let sql = `SELECT p.payment_ref, p.order_ref, o.customer_name, p.method, p.provider, p.provider_tx_id,
                        p.amount_cents, p.status, p.reconciliation_status, p.created_at
                 FROM payments p JOIN orders o ON o.id = p.order_id WHERE 1=1`;
      const params: string[] = [];
      if (startIso) {
        sql += ` AND p.created_at >= ?`;
        params.push(startIso);
      }
      if (endIso) {
        sql += ` AND p.created_at <= ?`;
        params.push(endIso);
      }
      sql += ` ORDER BY p.id DESC`;
      let rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
      if (q) {
        rows = rows.filter(
          (r) =>
            String(r.payment_ref).toLowerCase().includes(q) ||
            String(r.order_ref).toLowerCase().includes(q) ||
            String(r.customer_name).toLowerCase().includes(q)
        );
      }
      return {
        headers: ['Payment Ref', 'Order Ref', 'Customer', 'Method', 'Provider', 'Provider Tx', 'Amount ($)', 'Status', 'Reconciliation', 'Date'],
        rows: rows.map((r) => [
          r.payment_ref,
          r.order_ref,
          r.customer_name,
          r.method,
          r.provider,
          r.provider_tx_id || '-',
          (Number(r.amount_cents) / 100).toFixed(2),
          r.status,
          r.reconciliation_status,
          r.created_at,
        ]),
        raw: rows,
      };
    }

    if (category === 'complaints') {
      let sql = `SELECT ticket_ref, type, customer_name, customer_phone, order_ref, category, priority, status, resolution_notes, resolved_at, created_at
                 FROM tickets WHERE 1=1`;
      const params: string[] = [];
      if (startIso) {
        sql += ` AND created_at >= ?`;
        params.push(startIso);
      }
      if (endIso) {
        sql += ` AND created_at <= ?`;
        params.push(endIso);
      }
      sql += ` ORDER BY id DESC`;
      let rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
      if (q) {
        rows = rows.filter(
          (r) =>
            String(r.ticket_ref).toLowerCase().includes(q) ||
            String(r.customer_name).toLowerCase().includes(q) ||
            String(r.category).toLowerCase().includes(q)
        );
      }
      return {
        headers: ['Ticket Ref', 'Type', 'Customer', 'Phone', 'Order Ref', 'Category', 'Priority', 'Status', 'Resolution Notes', 'Resolved At', 'Created At'],
        rows: rows.map((r) => [
          r.ticket_ref,
          r.type,
          r.customer_name,
          r.customer_phone,
          r.order_ref || '-',
          r.category,
          r.priority,
          r.status,
          r.resolution_notes || '-',
          r.resolved_at || '-',
          r.created_at,
        ]),
        raw: rows,
      };
    }

    if (category === 'inventory') {
      let rows = db
        .prepare(
          `SELECT name, sku, stock_qty, reserved_qty, sold_qty, restocked_qty, damaged_qty, low_stock_threshold, price_cents, availability_type
           FROM products ORDER BY stock_qty ASC`
        )
        .all() as Array<Record<string, unknown>>;
      if (q) {
        rows = rows.filter(
          (r) => String(r.name).toLowerCase().includes(q) || String(r.sku).toLowerCase().includes(q)
        );
      }
      return {
        headers: ['Product Name', 'SKU', 'Available', 'Reserved', 'Sold', 'Restocked', 'Damaged', 'Threshold', 'Stock Status', 'Unit Price ($)'],
        rows: rows.map((r) => [
          r.name,
          r.sku,
          r.stock_qty,
          r.reserved_qty,
          r.sold_qty,
          r.restocked_qty,
          r.damaged_qty,
          r.low_stock_threshold,
          computeAlertLevel(
            Number(r.stock_qty),
            Number(r.low_stock_threshold),
            (r.availability_type as AvailabilityType) ?? 'ready_made'
          ),
          (Number(r.price_cents) / 100).toFixed(2),
        ]),
        raw: rows.map((r) => ({
          ...r,
          stock_status: computeAlertLevel(
            Number(r.stock_qty),
            Number(r.low_stock_threshold),
            (r.availability_type as AvailabilityType) ?? 'ready_made'
          ),
        })),
      };
    }

    // Default: orders report
    let sql = `SELECT o.order_ref, o.created_at, o.customer_name, o.customer_phone, o.city,
                      o.total_cents, o.payment_method, o.payment_status, o.order_status, o.fulfillment_status, o.is_archived,
                      cr.products_summary, cr.quantities_summary
               FROM orders o
               LEFT JOIN customer_records cr ON cr.order_id = o.id
               WHERE 1=1`;
    const params: string[] = [];
    if (startIso) {
      sql += ` AND o.created_at >= ?`;
      params.push(startIso);
    }
    if (endIso) {
      sql += ` AND o.created_at <= ?`;
      params.push(endIso);
    }
    sql += ` ORDER BY o.id DESC`;
    let rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    if (q) {
      rows = rows.filter(
        (r) =>
          String(r.order_ref).toLowerCase().includes(q) ||
          String(r.customer_name).toLowerCase().includes(q) ||
          String(r.products_summary ?? '').toLowerCase().includes(q)
      );
    }
    return {
      headers: ['Order Ref', 'Date', 'Customer', 'Phone', 'City', 'Products', 'Quantities', 'Total ($)', 'Method', 'Payment Status', 'Order Status', 'Archived'],
      rows: rows.map((r) => [
        r.order_ref,
        r.created_at,
        r.customer_name,
        r.customer_phone,
        r.city,
        r.products_summary ?? '',
        r.quantities_summary ?? '',
        (Number(r.total_cents) / 100).toFixed(2),
        r.payment_method,
        r.payment_status,
        r.order_status,
        r.is_archived ? 'Archived' : 'Active',
      ]),
      raw: rows,
    };
  }

  router.get('/reports', (req, res) => {
    const category = String(req.query.category ?? 'orders');
    const period = String(req.query.period ?? 'all');
    const from = String(req.query.from ?? '');
    const to = String(req.query.to ?? '');
    const search = String(req.query.search ?? '');
    const report = buildReportData(category, period, from, to, search);
    res.json({
      category,
      period,
      generatedAt: new Date().toISOString(),
      ...report,
    });
  });

  router.get('/reports/export', (req, res) => {
    const category = String(req.query.category ?? 'orders');
    const period = String(req.query.period ?? 'all');
    const from = String(req.query.from ?? '');
    const to = String(req.query.to ?? '');
    const search = String(req.query.search ?? '');
    const report = buildReportData(category, period, from, to, search);
    const csv = buildCsv(report.headers, report.rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="maison-apex-${category}-report.csv"`);
    res.send(csv);
  });

  // 15. Analytics (Real DB records only)
  router.get('/analytics', (req, res) => {
    const from = String(req.query.from ?? '');
    const to = String(req.query.to ?? '');
    let dateCond = '';
    const params: string[] = [];
    if (from) {
      dateCond += ` AND o.created_at >= ?`;
      params.push(from);
    }
    if (to) {
      dateCond += ` AND o.created_at <= ?`;
      params.push(`${to}T23:59:59.999Z`);
    }

    const salesByDate = db
      .prepare(
        `SELECT substr(o.created_at, 1, 10) AS day, COUNT(*) AS orders_count, COALESCE(SUM(o.total_cents), 0) AS revenue_cents
         FROM orders o
         WHERE o.order_status != 'cancelled' ${dateCond}
         GROUP BY day
         ORDER BY day ASC`
      )
      .all(...params);

    const bestSelling = db
      .prepare(
        `SELECT oi.product_name, oi.product_sku, SUM(oi.quantity) AS units_sold, SUM(oi.line_total_cents) AS revenue_cents
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         WHERE o.order_status != 'cancelled' ${dateCond}
         GROUP BY oi.product_sku, oi.product_name
         ORDER BY units_sold DESC
         LIMIT 8`
      )
      .all(...params);

    const paymentBreakdown = db
      .prepare(
        `SELECT status, method, COUNT(*) AS count, COALESCE(SUM(amount_cents), 0) AS amount_cents
         FROM payments
         GROUP BY status, method`
      )
      .all();

    const ticketVolume = db
      .prepare(`SELECT type, status, COUNT(*) AS count FROM tickets GROUP BY type, status`)
      .all();

    res.json({ salesByDate, bestSelling, paymentBreakdown, ticketVolume });
  });

  // 16. Notifications
  router.get('/notifications', (_req, res) => {
    const notifications = db.prepare(`SELECT * FROM notifications ORDER BY id DESC LIMIT 80`).all();
    res.json({ notifications });
  });

  router.post('/notifications/read-all', (_req, res) => {
    db.prepare(`UPDATE notifications SET read_by_admin = 1 WHERE read_by_admin = 0`).run();
    res.json({ updated: true });
  });

  // 17. File Management
  router.get('/files', (_req, res) => {
    const files = db.prepare(`SELECT * FROM files ORDER BY id DESC`).all();
    res.json({ files });
  });

  router.delete('/files/:id', (req: AuthenticatedAdminRequest, res) => {
    const fileId = Number(req.params.id);
    const file = db.prepare(`SELECT * FROM files WHERE id = ?`).get(fileId) as
      | { id: number; filename: string; original_name: string }
      | undefined;
    if (!file) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    const resolved = path.resolve(uploadDir, file.filename);
    if (resolved.startsWith(path.resolve(uploadDir) + path.sep) && fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
    db.prepare(`DELETE FROM files WHERE id = ?`).run(fileId);
    logAudit('AMINA MALIK', 'file.deleted', 'file', fileId, { originalName: file.original_name }, req.clientIp);
    res.json({ deleted: true });
  });

  // 18. Dedicated Cache Management (Strictly separates temporary cache from permanent records!)
  router.get('/cache', (_req, res) => {
    const now = new Date().toISOString();
    const orderCacheCount = (db.prepare(`SELECT COUNT(*) AS c FROM cache_entries WHERE cache_group = 'order_cache'`).get() as { c: number }).c;
    const paymentCacheCount = (db.prepare(`SELECT COUNT(*) AS c FROM cache_entries WHERE cache_group = 'payment_cache'`).get() as { c: number }).c;
    const reportCacheCount = (db.prepare(`SELECT COUNT(*) AS c FROM cache_entries WHERE cache_group IN ('report_cache', 'dashboard_stats')`).get() as { c: number }).c;
    const expiredCartCount = (db.prepare(`SELECT COUNT(*) AS c FROM carts WHERE expires_at < ?`).get(now) as { c: number }).c;
    const tempUploadCount = (db.prepare(`SELECT COUNT(*) AS c FROM files WHERE category = 'temp_upload'`).get() as { c: number }).c;
    const staleSessionsCount = (db.prepare(`SELECT COUNT(*) AS c FROM sessions WHERE expires_at < ?`).get(now) as { c: number }).c;

    const permanentCounts = {
      orders: (db.prepare(`SELECT COUNT(*) AS c FROM orders`).get() as { c: number }).c,
      customers: (db.prepare(`SELECT COUNT(*) AS c FROM customer_records`).get() as { c: number }).c,
      payments: (db.prepare(`SELECT COUNT(*) AS c FROM payments`).get() as { c: number }).c,
      refunds: (db.prepare(`SELECT COUNT(*) AS c FROM refunds`).get() as { c: number }).c,
      tickets: (db.prepare(`SELECT COUNT(*) AS c FROM tickets`).get() as { c: number }).c,
      inventoryMovements: (db.prepare(`SELECT COUNT(*) AS c FROM inventory_movements`).get() as { c: number }).c,
    };

    res.json({
      temporary: {
        orderCacheCount,
        paymentCacheCount,
        reportCacheCount,
        expiredCartCount,
        tempUploadCount,
        staleSessionsCount,
      },
      permanentCounts,
    });
  });

  router.post('/cache/clear', (req: AuthenticatedAdminRequest, res) => {
    const confirmed = req.body?.confirmed === true;
    const scopes: string[] = Array.isArray(req.body?.scopes) ? req.body.scopes.map(String) : [];
    if (!confirmed || scopes.length === 0) {
      res.status(400).json({ error: 'Explicit confirmation and at least one temporary cache scope are required.' });
      return;
    }

    const now = new Date().toISOString();
    const cleared: Record<string, number> = {};

    db.exec('BEGIN IMMEDIATE');
    try {
      if (scopes.includes('order_cache')) {
        const r = db.prepare(`DELETE FROM cache_entries WHERE cache_group = 'order_cache'`).run();
        cleared.order_cache = Number(r.changes);
      }
      if (scopes.includes('payment_cache')) {
        const r = db.prepare(`DELETE FROM cache_entries WHERE cache_group = 'payment_cache'`).run();
        cleared.payment_cache = Number(r.changes);
      }
      if (scopes.includes('expired_carts')) {
        const r = db.prepare(`DELETE FROM carts WHERE expires_at < ?`).run(now);
        cleared.expired_carts = Number(r.changes);
      }
      if (scopes.includes('stale_sessions')) {
        const r = db.prepare(`DELETE FROM sessions WHERE expires_at < ?`).run(now);
        cleared.stale_sessions = Number(r.changes);
      }
      if (scopes.includes('temp_uploads')) {
        const tempFiles = db.prepare(`SELECT id, filename FROM files WHERE category = 'temp_upload'`).all() as Array<{
          id: number;
          filename: string;
        }>;
        for (const f of tempFiles) {
          const resolved = path.resolve(uploadDir, f.filename);
          if (resolved.startsWith(path.resolve(uploadDir) + path.sep) && fs.existsSync(resolved)) {
            fs.unlinkSync(resolved);
          }
        }
        const r = db.prepare(`DELETE FROM files WHERE category = 'temp_upload'`).run();
        cleared.temp_uploads = Number(r.changes);
      }
      if (scopes.includes('rebuild_reports')) {
        db.prepare(`DELETE FROM cache_entries WHERE cache_group IN ('report_cache', 'dashboard_stats')`).run();
        const statsSnapshot = {
          orders: (db.prepare(`SELECT COUNT(*) AS c FROM orders`).get() as { c: number }).c,
          revenueCents: (db.prepare(`SELECT COALESCE(SUM(total_cents), 0) AS s FROM orders WHERE order_status != 'cancelled'`).get() as { s: number }).s,
          rebuiltAt: now,
        };
        const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
        db.prepare(
          `INSERT INTO cache_entries (cache_key, cache_group, payload_json, updated_at, expires_at)
           VALUES ('dashboard_stats:latest', 'dashboard_stats', ?, ?, ?)`
        ).run(JSON.stringify(statsSnapshot), now, expires);
        cleared.rebuilt_reports = 1;
      }

      logAudit('AMINA MALIK', 'cache.cleared', 'cache', scopes.join(','), { cleared }, req.clientIp);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: 'Cache clearing failed.' });
      return;
    }

    const permanentPreserved = {
      orders: (db.prepare(`SELECT COUNT(*) AS c FROM orders`).get() as { c: number }).c,
      customers: (db.prepare(`SELECT COUNT(*) AS c FROM customer_records`).get() as { c: number }).c,
      payments: (db.prepare(`SELECT COUNT(*) AS c FROM payments`).get() as { c: number }).c,
      tickets: (db.prepare(`SELECT COUNT(*) AS c FROM tickets`).get() as { c: number }).c,
    };

    res.json({ cleared, permanentPreserved });
  });

  // 19. Security, TOTP MFA & Audit Logs
  router.get('/mfa/status', (_req, res) => {
    const admin = db.prepare(`SELECT mfa_enabled, mfa_backup_hashes_json FROM admins WHERE id = 1`).get() as {
      mfa_enabled: number;
      mfa_backup_hashes_json: string;
    };
    let remainingBackupCodes = 0;
    try {
      const parsed = JSON.parse(admin?.mfa_backup_hashes_json || '[]');
      remainingBackupCodes = Array.isArray(parsed) ? parsed.length : 0;
    } catch {
      remainingBackupCodes = 0;
    }
    res.json({
      mfaEnabled: admin?.mfa_enabled === 1,
      remainingBackupCodes,
    });
  });

  router.post('/mfa/setup', (req: AuthenticatedAdminRequest, res) => {
    const admin = db.prepare(`SELECT email, mfa_enabled FROM admins WHERE id = 1`).get() as {
      email: string;
      mfa_enabled: number;
    };
    const secret = generateTotpSecret();
    const recoveryCodes = generateRecoveryCodes(6);
    const hashedCodes = recoveryCodes.map((code) => scryptHashPassword(code));
    const otpAuthUri = buildOtpAuthUri(admin?.email || 'amina.malik@maisonapex.com', 'Maison Apex Crochet', secret);

    db.prepare(
      `UPDATE admins SET mfa_secret = ?, mfa_backup_hashes_json = ?, mfa_enabled = 0, updated_at = ? WHERE id = 1`
    ).run(secret, JSON.stringify(hashedCodes), new Date().toISOString());

    logAudit('AMINA MALIK', 'admin.mfa_setup_initiated', 'admin', 1, {}, req.clientIp);
    res.json({
      secret,
      otpAuthUri,
      recoveryCodes,
      mfaEnabled: false,
    });
  });

  router.post('/mfa/enable', (req: AuthenticatedAdminRequest, res) => {
    const code = String(req.body?.code ?? '').trim();
    const admin = db.prepare(`SELECT mfa_secret FROM admins WHERE id = 1`).get() as { mfa_secret: string } | undefined;
    if (!admin?.mfa_secret) {
      res.status(400).json({ error: 'Generate an MFA setup secret first.' });
      return;
    }
    if (!verifyTotpCode(admin.mfa_secret, code)) {
      res.status(400).json({ error: 'Invalid 6-digit authenticator verification code.' });
      return;
    }
    db.prepare(`UPDATE admins SET mfa_enabled = 1, updated_at = ? WHERE id = 1`).run(new Date().toISOString());
    logAudit('AMINA MALIK', 'admin.mfa_enabled', 'admin', 1, {}, req.clientIp);
    res.json({ mfaEnabled: true });
  });

  router.post('/mfa/disable', (req: AuthenticatedAdminRequest, res) => {
    const password = String(req.body?.password ?? '');
    const code = String(req.body?.code ?? '').trim();
    const admin = db.prepare(`SELECT password_salt, password_hash, mfa_secret, mfa_enabled FROM admins WHERE id = 1`).get() as {
      password_salt: string;
      password_hash: string;
      mfa_secret: string;
      mfa_enabled: number;
    };
    if (!admin.mfa_enabled) {
      res.json({ mfaEnabled: false });
      return;
    }
    if (!verifyScryptPassword(password, admin.password_salt, admin.password_hash)) {
      res.status(401).json({ error: 'Current password verification failed.' });
      return;
    }
    if (!verifyTotpCode(admin.mfa_secret, code)) {
      res.status(401).json({ error: 'Valid 6-digit authenticator code required to disable MFA.' });
      return;
    }
    db.prepare(
      `UPDATE admins SET mfa_enabled = 0, mfa_secret = '', mfa_backup_hashes_json = '[]', updated_at = ? WHERE id = 1`
    ).run(new Date().toISOString());
    logAudit('AMINA MALIK', 'admin.mfa_disabled', 'admin', 1, {}, req.clientIp);
    res.json({ mfaEnabled: false });
  });

  router.get('/audit-logs', (_req, res) => {
    const logs = db.prepare(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT 120`).all();
    const loginAttempts = db.prepare(`SELECT id, identifier, ip_address, success, created_at FROM login_attempts ORDER BY id DESC LIMIT 40`).all();
    const activeSessions = db
      .prepare(`SELECT id, subject_type, role, ip_address, last_active_at, expires_at, created_at FROM sessions WHERE expires_at > ? ORDER BY id DESC`)
      .all(new Date().toISOString());
    const admin = db.prepare(`SELECT mfa_enabled, mfa_backup_hashes_json FROM admins WHERE id = 1`).get() as {
      mfa_enabled: number;
      mfa_backup_hashes_json: string;
    };
    let remainingBackupCodes = 0;
    try {
      const parsed = JSON.parse(admin?.mfa_backup_hashes_json || '[]');
      remainingBackupCodes = Array.isArray(parsed) ? parsed.length : 0;
    } catch {
      remainingBackupCodes = 0;
    }
    res.json({
      logs,
      loginAttempts,
      activeSessions,
      mfaEnabled: admin?.mfa_enabled === 1,
      remainingBackupCodes,
    });
  });

  // 20. System Health & Database Backup
  router.get('/system-health', (_req, res) => {
    const integrity = db.prepare(`PRAGMA integrity_check`).get() as { integrity_check: string };
    const integrations = getIntegrationStatus();
    const dbSizeBytes = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
    const admin = db.prepare(`SELECT mfa_enabled FROM admins WHERE id = 1`).get() as { mfa_enabled: number };
    res.json({
      uptimeSeconds: Math.floor(process.uptime()),
      database: {
        engine: 'SQLite (WAL Mode)',
        integrity: integrity.integrity_check,
        sizeBytes: dbSizeBytes,
      },
      integrations,
      adminIdentity: 'AMINA MALIK (Single Administrator Lock Active)',
      mfaEnabled: admin?.mfa_enabled === 1,
      idleTimeoutMinutes: 30,
      sessionSecretConfigured: Boolean((process.env.SESSION_SECRET ?? '').trim()),
      vercelRuntime: Boolean(process.env.VERCEL),
      dbPathMode: process.env.SQLITE_DB_PATH
        ? 'custom_path'
        : process.env.VERCEL
          ? 'vercel_tmp_ephemeral'
          : 'local_disk',
      storagePathReady: fs.existsSync(uploadDir),
    });
  });

  router.get('/system/backup', (req: AuthenticatedAdminRequest, res) => {
    const backupName = `maison-apex-backup-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.db`;
    const backupPath = path.resolve(path.dirname(DB_PATH), backupName);
    try {
      // Safe consistent snapshot via SQLite VACUUM INTO
      const escapedPath = backupPath.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escapedPath}'`);
      const buf = fs.readFileSync(backupPath);
      logAudit('AMINA MALIK', 'system.database_backup_downloaded', 'database', 'apex_commerce.db', { sizeBytes: buf.length }, req.clientIp);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment; filename="maison-apex-backup.db"');
      res.send(buf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to export database snapshot.' });
    } finally {
      if (fs.existsSync(backupPath)) {
        fs.unlinkSync(backupPath);
      }
    }
  });

  // 21. Configuration
  router.get('/config', (_req, res) => {
    res.json({ config: getStoreConfig() });
  });

  router.put('/config', (req: AuthenticatedAdminRequest, res) => {
    const updates = req.body?.config as Record<string, unknown> | undefined;
    if (!updates || typeof updates !== 'object') {
      res.status(400).json({ error: 'Configuration object is required.' });
      return;
    }
    const allowedKeys = new Set([
      'store_name',
      'announcement_text',
      'announcement_enabled',
      'hero_kicker',
      'hero_title',
      'hero_subtitle',
      'hero_image_url',
      'delivery_fee_cents',
      'free_shipping_threshold_cents',
      'auto_archive_rule',
      'allow_negative_stock',
      'support_email',
      'social_instagram',
      'social_pinterest',
    ]);
    const now = new Date().toISOString();
    const stmt = db.prepare(
      `INSERT INTO store_config (config_key, config_value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(config_key) DO UPDATE SET config_value = excluded.config_value, updated_at = excluded.updated_at`
    );
    for (const [key, val] of Object.entries(updates)) {
      if (allowedKeys.has(key)) {
        stmt.run(key, String(val ?? ''), now);
      }
    }
    logAudit('AMINA MALIK', 'config.updated', 'store_config', 'global', { keys: Object.keys(updates) }, req.clientIp);
    res.json({ config: getStoreConfig() });
  });

  return router;
}
