import React, { useState } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  FileText,
  KeyRound,
  Printer,
  RefreshCw,
  Shield,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiRequest, formatCurrency, triggerBlobDownload, triggerCsvDownload } from '../api';
import { Ticket } from '../types';

export type AdminSection =
  | 'overview'
  | 'products'
  | 'categories'
  | 'designs'
  | 'customers'
  | 'active_orders'
  | 'archived_orders'
  | 'payments'
  | 'inventory'
  | 'alerts'
  | 'complaints'
  | 'tickets'
  | 'customer_records'
  | 'reports'
  | 'analytics'
  | 'notifications'
  | 'files'
  | 'cache'
  | 'security'
  | 'health'
  | 'config';

interface OpsProps {
  section: AdminSection;
  tickets: Ticket[];
  customerRecords: Array<Record<string, unknown>>;
  reportData: {
    category: string;
    period: string;
    headers: string[];
    rows: unknown[][];
    generatedAt: string;
  } | null;
  analytics: {
    salesByDate: Array<{ day: string; orders_count: number; revenue_cents: number }>;
    bestSelling: Array<{ product_name: string; product_sku: string; units_sold: number; revenue_cents: number }>;
    paymentBreakdown: Array<{ status: string; method: string; count: number; amount_cents: number }>;
    ticketVolume: Array<{ type: string; status: string; count: number }>;
  } | null;
  notifications: Array<Record<string, unknown>>;
  files: Array<Record<string, unknown>>;
  cacheInfo: {
    temporary: Record<string, number>;
    permanentCounts: Record<string, number>;
  } | null;
  auditData: {
    logs: Array<Record<string, unknown>>;
    loginAttempts: Array<Record<string, unknown>>;
    activeSessions: Array<Record<string, unknown>>;
    mfaEnabled?: boolean;
    remainingBackupCodes?: number;
  } | null;
  health: {
    uptimeSeconds: number;
    database: { engine: string; integrity: string; sizeBytes: number };
    integrations: { smtpConfigured: boolean; smtpHost: string; stripeConfigured: boolean; stripeWebhookConfigured: boolean };
    adminIdentity: string;
    mfaEnabled?: boolean;
    idleTimeoutMinutes?: number;
    sessionSecretConfigured?: boolean;
    vercelRuntime?: boolean;
    dbPathMode?: string;
    storagePathReady: boolean;
  } | null;
  config: Record<string, string>;
  onRefresh: () => Promise<void>;
  onLoadReports: (category: string, period: string, from: string, to: string, search: string) => Promise<void>;
  onSearchRecords: (search: string) => Promise<void>;
  onStoreChanged: () => void;
}

export const AdminOpsPanels: React.FC<OpsProps> = ({
  section,
  tickets,
  customerRecords,
  reportData,
  analytics,
  notifications,
  files,
  cacheInfo,
  auditData,
  health,
  config,
  onRefresh,
  onLoadReports,
  onSearchRecords,
  onStoreChanged,
}) => {
  const [replyText, setReplyText] = useState<Record<number, string>>({});
  const [replyStatus, setReplyStatus] = useState<Record<number, string>>({});
  const [resolutionText, setResolutionText] = useState<Record<number, string>>({});

  const [recordSearch, setRecordSearch] = useState('');
  const [repCategory, setRepCategory] = useState('orders');
  const [repPeriod, setRepPeriod] = useState('all');
  const [repFrom, setRepFrom] = useState('');
  const [repTo, setRepTo] = useState('');
  const [repSearch, setRepSearch] = useState('');

  // Cache management
  const [cacheScopes, setCacheScopes] = useState<string[]>([
    'order_cache',
    'payment_cache',
    'expired_carts',
    'stale_sessions',
    'temp_uploads',
    'rebuild_reports',
  ]);
  const [cacheConfirmOpen, setCacheConfirmOpen] = useState(false);
  const [cacheResult, setCacheResult] = useState<{
    cleared: Record<string, number>;
    permanentPreserved: Record<string, number>;
  } | null>(null);

  // Password change & TOTP MFA
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [pwMsg, setPwMsg] = useState('');
  const [mfaSetupData, setMfaSetupData] = useState<{
    secret: string;
    otpAuthUri: string;
    recoveryCodes: string[];
  } | null>(null);
  const [mfaEnableCode, setMfaEnableCode] = useState('');
  const [mfaDisablePw, setMfaDisablePw] = useState('');
  const [mfaDisableCode, setMfaDisableCode] = useState('');
  const [mfaMsg, setMfaMsg] = useState('');
  const [backupDownloading, setBackupDownloading] = useState(false);

  // Config draft
  const [cfgDraft, setCfgDraft] = useState<Record<string, string>>(config);
  const [cfgSavedMsg, setCfgSavedMsg] = useState('');

  const [fileUploadCat, setFileUploadCat] = useState('product_image');
  const [opMsg, setOpMsg] = useState('');

  React.useEffect(() => {
    setCfgDraft(config);
  }, [config]);

  async function handleTicketRespond(t: Ticket) {
    await apiRequest(`/api/admin/tickets/${t.id}/respond`, {
      method: 'POST',
      auth: 'admin',
      body: {
        message: replyText[t.id] || '',
        status: replyStatus[t.id] || t.status,
        resolutionNotes: resolutionText[t.id] ?? t.resolution_notes,
      },
    });
    setReplyText((p) => ({ ...p, [t.id]: '' }));
    setOpMsg(`Updated ticket ${t.ticket_ref}.`);
    await onRefresh();
  }

  async function handleDownloadRecordsCsv() {
    const csv = await apiRequest<string>(
      `/api/admin/customer-records/export?search=${encodeURIComponent(recordSearch)}`,
      { auth: 'admin' }
    );
    triggerCsvDownload(csv, 'maison-apex-customer-records.csv');
  }

  async function handleDownloadReportCsv() {
    const q = new URLSearchParams({
      category: repCategory,
      period: repPeriod,
      from: repFrom,
      to: repTo,
      search: repSearch,
    });
    const csv = await apiRequest<string>(`/api/admin/reports/export?${q.toString()}`, { auth: 'admin' });
    triggerCsvDownload(csv, `maison-apex-${repCategory}-report.csv`);
  }

  async function handleClearCache() {
    const res = await apiRequest<{
      cleared: Record<string, number>;
      permanentPreserved: Record<string, number>;
    }>('/api/admin/cache/clear', {
      method: 'POST',
      auth: 'admin',
      body: { confirmed: true, scopes: cacheScopes },
    });
    setCacheResult(res);
    setCacheConfirmOpen(false);
    await onRefresh();
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('category', fileUploadCat);
    fd.append('file', file);
    await apiRequest('/api/uploads', { method: 'POST', auth: 'admin', body: fd, isFormData: true });
    setOpMsg(`Uploaded ${file.name}.`);
    await onRefresh();
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwMsg('');
    try {
      await apiRequest('/api/auth/admin/change-password', {
        method: 'POST',
        auth: 'admin',
        body: { currentPassword: curPw, newPassword: newPw },
      });
      setCurPw('');
      setNewPw('');
      setPwMsg('Administrator password updated with salted scrypt hash.');
      await onRefresh();
    } catch (err) {
      setPwMsg(err instanceof Error ? err.message : 'Password change failed.');
    }
  }

  async function handleStartMfaSetup() {
    setMfaMsg('');
    try {
      const res = await apiRequest<{ secret: string; otpAuthUri: string; recoveryCodes: string[] }>('/api/admin/mfa/setup', {
        method: 'POST',
        auth: 'admin',
      });
      setMfaSetupData(res);
      setMfaEnableCode('');
      setMfaMsg('Scan or copy this secret into your authenticator app, then verify with a 6-digit code below.');
    } catch (err) {
      setMfaMsg(err instanceof Error ? err.message : 'Unable to start MFA setup.');
    }
  }

  async function handleEnableMfa(e: React.FormEvent) {
    e.preventDefault();
    setMfaMsg('');
    try {
      await apiRequest('/api/admin/mfa/enable', {
        method: 'POST',
        auth: 'admin',
        body: { code: mfaEnableCode },
      });
      setMfaSetupData(null);
      setMfaEnableCode('');
      setMfaMsg('Two-factor authentication is now enabled for AMINA MALIK.');
      await onRefresh();
    } catch (err) {
      setMfaMsg(err instanceof Error ? err.message : 'Unable to enable MFA.');
    }
  }

  async function handleDisableMfa(e: React.FormEvent) {
    e.preventDefault();
    setMfaMsg('');
    try {
      await apiRequest('/api/admin/mfa/disable', {
        method: 'POST',
        auth: 'admin',
        body: { password: mfaDisablePw, code: mfaDisableCode },
      });
      setMfaDisablePw('');
      setMfaDisableCode('');
      setMfaMsg('Two-factor authentication has been disabled.');
      await onRefresh();
    } catch (err) {
      setMfaMsg(err instanceof Error ? err.message : 'Unable to disable MFA.');
    }
  }

  async function handleDownloadBackup() {
    setBackupDownloading(true);
    try {
      const blob = await apiRequest<Blob>('/api/admin/system/backup', { auth: 'admin' });
      triggerBlobDownload(blob, `maison-apex-backup-${new Date().toISOString().slice(0, 10)}.db`);
      await onRefresh();
    } finally {
      setBackupDownloading(false);
    }
  }

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    await apiRequest('/api/admin/config', {
      method: 'PUT',
      auth: 'admin',
      body: { config: cfgDraft },
    });
    setCfgSavedMsg('Storefront & automation rules saved.');
    onStoreChanged();
    await onRefresh();
  }

  if (section === 'complaints' || section === 'tickets') {
    const filtered = tickets.filter((t) => (section === 'complaints' ? t.type === 'complaint' : t.type === 'support'));
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-zinc-900">
            {section === 'complaints' ? 'Customer Complaints' : 'Support Tickets'} ({filtered.length})
          </h2>
          {opMsg && <span className="text-xs text-emerald-700">{opMsg}</span>}
        </div>
        {filtered.length === 0 ? (
          <div className="border border-zinc-200 bg-white p-8 text-center text-sm text-zinc-500">
            No {section === 'complaints' ? 'complaints' : 'support tickets'} recorded.
          </div>
        ) : (
          <div className="space-y-4">
            {filtered.map((t) => (
              <div key={t.id} className="border border-zinc-200 bg-white p-5">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-100 pb-3">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-zinc-500">
                      <span className="font-mono font-semibold text-zinc-900">{t.ticket_ref}</span>
                      <span>·</span>
                      <span>{t.category}</span>
                      <span>·</span>
                      <span className="uppercase">{t.priority} priority</span>
                      {t.order_ref && (
                        <>
                          <span>·</span>
                          <span className="font-mono">{t.order_ref}</span>
                        </>
                      )}
                    </div>
                    <h3 className="mt-1 text-sm font-semibold text-zinc-900">{t.subject}</h3>
                    <div className="mt-0.5 text-xs text-zinc-600">
                      {t.customer_name} · {t.customer_phone} {t.customer_email ? `· ${t.customer_email}` : ''}
                    </div>
                  </div>
                  <select
                    aria-label={`Status for ${t.ticket_ref}`}
                    value={replyStatus[t.id] ?? t.status}
                    onChange={(e) => setReplyStatus((p) => ({ ...p, [t.id]: e.target.value }))}
                    className="border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-800"
                  >
                    <option value="open">Open</option>
                    <option value="in_progress">In Progress</option>
                    <option value="resolved">Resolved</option>
                    <option value="closed">Closed</option>
                  </select>
                </div>

                <p className="mt-3 text-sm text-zinc-700">{t.description}</p>
                {t.attachment_url && (
                  <a
                    href={t.attachment_url}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2 inline-block text-xs font-medium text-zinc-900 underline"
                  >
                    View Customer Attachment
                  </a>
                )}

                {(t.messages ?? []).length > 0 && (
                  <div className="mt-3 space-y-2 border-t border-zinc-100 pt-3">
                    {(t.messages ?? []).map((m) => (
                      <div key={m.id} className="bg-zinc-50 px-3 py-2 text-xs">
                        <span className="font-semibold text-zinc-900">{m.sender_name}: </span>
                        <span className="text-zinc-700">{m.message}</span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <input
                    value={replyText[t.id] ?? ''}
                    onChange={(e) => setReplyText((p) => ({ ...p, [t.id]: e.target.value }))}
                    placeholder="Write response as AMINA MALIK..."
                    className="border border-zinc-300 px-3 py-2 text-xs"
                  />
                  <input
                    value={resolutionText[t.id] ?? t.resolution_notes ?? ''}
                    onChange={(e) => setResolutionText((p) => ({ ...p, [t.id]: e.target.value }))}
                    placeholder="Internal / resolution notes..."
                    className="border border-zinc-300 px-3 py-2 text-xs"
                  />
                </div>
                <div className="mt-3 flex justify-end">
                  <button
                    type="button"
                    onClick={() => handleTicketRespond(t)}
                    className="bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800"
                  >
                    Save Response &amp; Status
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (section === 'customer_records') {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-zinc-900">Automated Customer Records Ledger</h2>
            <p className="text-xs text-zinc-500">
              Generated directly from database orders; updates automatically without duplicate rows.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={recordSearch}
              onChange={(e) => {
                setRecordSearch(e.target.value);
                void onSearchRecords(e.target.value);
              }}
              placeholder="Search customer, phone, order ref..."
              className="border border-zinc-300 px-3 py-2 text-xs"
            />
            <button
              type="button"
              onClick={handleDownloadRecordsCsv}
              className="inline-flex items-center gap-2 bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Download CSV (Excel)</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto border border-zinc-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-600">
              <tr>
                <th className="px-3 py-2.5 font-semibold">Order Ref</th>
                <th className="px-3 py-2.5 font-semibold">Date</th>
                <th className="px-3 py-2.5 font-semibold">Customer</th>
                <th className="px-3 py-2.5 font-semibold">Phone / Email</th>
                <th className="px-3 py-2.5 font-semibold">City</th>
                <th className="px-3 py-2.5 font-semibold">Products &amp; Qty</th>
                <th className="px-3 py-2.5 text-right font-semibold">Final Total</th>
                <th className="px-3 py-2.5 font-semibold">Payment</th>
                <th className="px-3 py-2.5 font-semibold">Order Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {customerRecords.map((r) => (
                <tr key={String(r.id)} className="hover:bg-zinc-50">
                  <td className="px-3 py-2.5 font-mono font-medium text-zinc-900">{String(r.order_ref)}</td>
                  <td className="px-3 py-2.5 font-mono text-zinc-600">{String(r.order_date).slice(0, 10)}</td>
                  <td className="px-3 py-2.5 font-medium text-zinc-900">{String(r.customer_name)}</td>
                  <td className="px-3 py-2.5 text-zinc-600">
                    {String(r.phone)} {r.email ? `· ${String(r.email)}` : ''}
                  </td>
                  <td className="px-3 py-2.5 text-zinc-600">{String(r.city)}</td>
                  <td className="px-3 py-2.5 max-w-xs truncate text-zinc-700" title={String(r.quantities_summary)}>
                    {String(r.quantities_summary)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-900">
                    {formatCurrency(Number(r.final_amount_cents))}
                  </td>
                  <td className="px-3 py-2.5 uppercase text-zinc-700">
                    {String(r.payment_method)} · {String(r.payment_status)}
                  </td>
                  <td className="px-3 py-2.5 uppercase text-zinc-700">{String(r.order_status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (section === 'reports') {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-zinc-900">Automated Enterprise Reports</h2>
            <p className="text-xs text-zinc-500">Live database reports across customers, orders, payments, complaints, and inventory.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 no-print">
            <button
              type="button"
              onClick={handleDownloadReportCsv}
              className="inline-flex items-center gap-2 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-zinc-800"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export CSV</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-2 border border-zinc-300 bg-white px-3.5 py-2 text-xs font-medium text-zinc-800 hover:bg-zinc-50"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>Print Report</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 border border-zinc-200 bg-white p-4 sm:grid-cols-5 no-print">
          <select
            aria-label="Report category"
            value={repCategory}
            onChange={(e) => {
              setRepCategory(e.target.value);
              void onLoadReports(e.target.value, repPeriod, repFrom, repTo, repSearch);
            }}
            className="border border-zinc-300 bg-white px-3 py-2 text-xs"
          >
            <option value="orders">Order Reports</option>
            <option value="customers">Customer Reports</option>
            <option value="payments">Payment Reports</option>
            <option value="complaints">Complaint &amp; Ticket Reports</option>
            <option value="inventory">Inventory Reports</option>
          </select>

          <select
            aria-label="Report period"
            value={repPeriod}
            onChange={(e) => {
              setRepPeriod(e.target.value);
              void onLoadReports(repCategory, e.target.value, repFrom, repTo, repSearch);
            }}
            className="border border-zinc-300 bg-white px-3 py-2 text-xs"
          >
            <option value="all">All Time</option>
            <option value="daily">Daily (Today)</option>
            <option value="weekly">Weekly (7 Days)</option>
            <option value="monthly">Monthly (30 Days)</option>
            <option value="custom">Custom Range</option>
          </select>

          <input
            type="date"
            value={repFrom}
            disabled={repPeriod !== 'custom'}
            onChange={(e) => setRepFrom(e.target.value)}
            className="border border-zinc-300 px-3 py-2 text-xs disabled:bg-zinc-50"
          />
          <input
            type="date"
            value={repTo}
            disabled={repPeriod !== 'custom'}
            onChange={(e) => setRepTo(e.target.value)}
            className="border border-zinc-300 px-3 py-2 text-xs disabled:bg-zinc-50"
          />
          <div className="flex gap-2">
            <input
              value={repSearch}
              onChange={(e) => setRepSearch(e.target.value)}
              placeholder="Filter rows..."
              className="w-full border border-zinc-300 px-3 py-2 text-xs"
            />
            <button
              type="button"
              onClick={() => onLoadReports(repCategory, repPeriod, repFrom, repTo, repSearch)}
              className="bg-zinc-900 px-3 py-2 text-xs font-medium text-white"
            >
              Run
            </button>
          </div>
        </div>

        {reportData && (
          <div className="overflow-x-auto border border-zinc-200 bg-white">
            <div className="border-b border-zinc-100 px-4 py-2 text-xs text-zinc-500">
              Showing {reportData.rows.length} record(s) · Generated {new Date(reportData.generatedAt).toLocaleString()}
            </div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-600">
                <tr>
                  {reportData.headers.map((h) => (
                    <th key={h} className="px-3 py-2.5 font-semibold whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {reportData.rows.map((row, idx) => (
                  <tr key={idx} className="hover:bg-zinc-50">
                    {row.map((cell, cIdx) => (
                      <td key={cIdx} className="px-3 py-2 font-mono text-zinc-700 whitespace-nowrap">
                        {String(cell ?? '')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  if (section === 'analytics') {
    return (
      <div className="space-y-6">
        <h2 className="text-lg font-semibold text-zinc-900">Real-Time Business Analytics</h2>
        {!analytics ? (
          <div className="text-xs text-zinc-500">Loading analytics...</div>
        ) : (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="border border-zinc-200 bg-white p-5">
              <h3 className="mb-3 text-sm font-semibold text-zinc-900">Sales Trend by Date</h3>
              <div className="space-y-2">
                {analytics.salesByDate.map((d) => (
                  <div key={d.day} className="flex items-center justify-between border-b border-zinc-100 pb-2 text-xs">
                    <span className="font-mono text-zinc-700">{d.day}</span>
                    <span className="text-zinc-500">{d.orders_count} order(s)</span>
                    <span className="font-mono font-semibold tabular-nums text-zinc-900">
                      {formatCurrency(d.revenue_cents)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="border border-zinc-200 bg-white p-5">
              <h3 className="mb-3 text-sm font-semibold text-zinc-900">Best-Selling Products</h3>
              <div className="space-y-2">
                {analytics.bestSelling.map((p) => (
                  <div key={p.product_sku} className="flex items-center justify-between border-b border-zinc-100 pb-2 text-xs">
                    <div>
                      <div className="font-medium text-zinc-900">{p.product_name}</div>
                      <div className="font-mono text-zinc-500">{p.product_sku}</div>
                    </div>
                    <div className="text-right">
                      <div className="font-mono font-semibold tabular-nums text-zinc-900">
                        {formatCurrency(p.revenue_cents)}
                      </div>
                      <div className="text-zinc-500">{p.units_sold} sold</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="border border-zinc-200 bg-white p-5">
              <h3 className="mb-3 text-sm font-semibold text-zinc-900">Payment Reconciliation Split</h3>
              <div className="space-y-2 text-xs">
                {analytics.paymentBreakdown.map((b, i) => (
                  <div key={i} className="flex justify-between border-b border-zinc-100 pb-2">
                    <span className="uppercase text-zinc-700">
                      {b.method} · {b.status}
                    </span>
                    <span className="font-mono tabular-nums text-zinc-900">
                      {b.count} tx · {formatCurrency(b.amount_cents)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="border border-zinc-200 bg-white p-5">
              <h3 className="mb-3 text-sm font-semibold text-zinc-900">Support &amp; Complaint Volume</h3>
              <div className="space-y-2 text-xs">
                {analytics.ticketVolume.map((t, i) => (
                  <div key={i} className="flex justify-between border-b border-zinc-100 pb-2">
                    <span className="uppercase text-zinc-700">
                      {t.type} · {t.status}
                    </span>
                    <span className="font-mono font-semibold tabular-nums text-zinc-900">{t.count}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (section === 'notifications') {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-zinc-900">System &amp; Email Notifications ({notifications.length})</h2>
          <button
            type="button"
            onClick={async () => {
              await apiRequest('/api/admin/notifications/read-all', { method: 'POST', auth: 'admin' });
              await onRefresh();
            }}
            className="border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
          >
            Mark All Read
          </button>
        </div>
        <div className="divide-y divide-zinc-200 border border-zinc-200 bg-white">
          {notifications.map((n) => (
            <div key={String(n.id)} className="p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-zinc-900">{String(n.subject)}</span>
                <span className="font-mono text-zinc-500">
                  {String(n.channel).toUpperCase()} · {String(n.delivery_status).toUpperCase()} ·{' '}
                  {new Date(String(n.created_at)).toLocaleString()}
                </span>
              </div>
              <p className="mt-1 text-zinc-600">{String(n.body)}</p>
              {n.error_message ? <p className="mt-1 text-amber-700">Note: {String(n.error_message)}</p> : null}
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (section === 'files') {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-zinc-900">File Management ({files.length})</h2>
          <div className="flex items-center gap-2">
            <select
              value={fileUploadCat}
              onChange={(e) => setFileUploadCat(e.target.value)}
              className="border border-zinc-300 bg-white px-3 py-2 text-xs"
            >
              <option value="product_image">Product Image</option>
              <option value="product_design">Product Design</option>
              <option value="document">Supporting Document</option>
              <option value="temp_upload">Temporary Upload</option>
            </select>
            <label className="inline-flex cursor-pointer items-center gap-2 bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800">
              <Upload className="h-3.5 w-3.5" />
              <span>Upload File</span>
              <input type="file" accept=".jpg,.jpeg,.png,.webp,.pdf,.txt" onChange={handleFileUpload} className="hidden" />
            </label>
          </div>
        </div>
        {opMsg && <p className="text-xs text-emerald-700">{opMsg}</p>}
        <div className="overflow-x-auto border border-zinc-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-600">
              <tr>
                <th className="px-3 py-2.5 font-semibold">Original Name</th>
                <th className="px-3 py-2.5 font-semibold">Category</th>
                <th className="px-3 py-2.5 font-semibold">MIME Type</th>
                <th className="px-3 py-2.5 font-semibold">Size</th>
                <th className="px-3 py-2.5 font-semibold">URL</th>
                <th className="px-3 py-2.5 text-right font-semibold">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {files.map((f) => (
                <tr key={String(f.id)}>
                  <td className="px-3 py-2.5 font-medium text-zinc-900">{String(f.original_name)}</td>
                  <td className="px-3 py-2.5 text-zinc-600">{String(f.category)}</td>
                  <td className="px-3 py-2.5 font-mono text-zinc-600">{String(f.mime_type)}</td>
                  <td className="px-3 py-2.5 font-mono tabular-nums">{Math.round(Number(f.size_bytes) / 1024)} KB</td>
                  <td className="px-3 py-2.5 font-mono text-zinc-700">
                    <a href={String(f.url)} target="_blank" rel="noreferrer" className="underline">
                      {String(f.url)}
                    </a>
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={async () => {
                        await apiRequest(`/api/admin/files/${f.id}`, { method: 'DELETE', auth: 'admin' });
                        await onRefresh();
                      }}
                      className="inline-flex items-center gap-1 text-red-600 hover:underline"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Delete</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (section === 'cache') {
    const toggleScope = (scope: string) => {
      setCacheScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]));
    };
    return (
      <div className="space-y-6">
        <div>
          <h2 className="text-lg font-semibold text-zinc-900">Order &amp; Payment Cache Management</h2>
          <p className="mt-1 text-xs text-zinc-600">
            Clear temporary cache, expired cart sessions, and stale report caches without deleting any permanent orders, customer records, payments, refunds, or complaints.
          </p>
        </div>

        {cacheInfo && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="border border-zinc-200 bg-white p-5">
              <h3 className="mb-3 text-sm font-semibold text-zinc-900">Temporary Cache Scopes (Safe to Clear)</h3>
              <div className="space-y-2.5 text-xs">
                {[
                  ['order_cache', 'Temporary Order Cache', cacheInfo.temporary.orderCacheCount],
                  ['payment_cache', 'Temporary Payment Cache', cacheInfo.temporary.paymentCacheCount],
                  ['expired_carts', 'Expired Shopping Carts', cacheInfo.temporary.expiredCartCount],
                  ['stale_sessions', 'Expired Auth Sessions', cacheInfo.temporary.staleSessionsCount],
                  ['temp_uploads', 'Temporary Upload Files', cacheInfo.temporary.tempUploadCount],
                  ['rebuild_reports', 'Refresh Dashboard Stats & Rebuild Report Cache', cacheInfo.temporary.reportCacheCount],
                ].map(([key, label, count]) => (
                  <label key={String(key)} className="flex items-center justify-between border border-zinc-200 p-3">
                    <span className="flex items-center gap-2.5 font-medium text-zinc-800">
                      <input
                        type="checkbox"
                        checked={cacheScopes.includes(String(key))}
                        onChange={() => toggleScope(String(key))}
                      />
                      {label}
                    </span>
                    <span className="font-mono tabular-nums text-zinc-500">{count}</span>
                  </label>
                ))}
              </div>

              <button
                type="button"
                disabled={cacheScopes.length === 0}
                onClick={() => setCacheConfirmOpen(true)}
                className="mt-4 inline-flex w-full items-center justify-center gap-2 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:bg-zinc-300"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Clear Selected Temporary Cache</span>
              </button>
            </div>

            <div className="border border-zinc-200 bg-zinc-50 p-5">
              <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-zinc-900">
                <Database className="h-4 w-4" />
                <span>Protected Permanent Business Records (Never Deleted)</span>
              </h3>
              <div className="space-y-2 text-xs">
                {Object.entries(cacheInfo.permanentCounts).map(([k, v]) => (
                  <div key={k} className="flex justify-between border-b border-zinc-200 pb-2">
                    <span className="capitalize text-zinc-600">{k.replace(/([A-Z])/g, ' $1')}</span>
                    <span className="font-mono font-semibold tabular-nums text-zinc-900">{v}</span>
                  </div>
                ))}
              </div>
              {cacheResult && (
                <div className="mt-4 border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                  <div className="font-semibold">Temporary cache operation completed</div>
                  <div className="mt-1 font-mono">Cleared: {JSON.stringify(cacheResult.cleared)}</div>
                  <div className="mt-1 font-mono">Permanent intact: {JSON.stringify(cacheResult.permanentPreserved)}</div>
                </div>
              )}
            </div>
          </div>
        )}

        {cacheConfirmOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/40 p-4" role="dialog" aria-modal="true">
            <div className="w-full max-w-md border border-zinc-200 bg-white p-6 shadow-xl">
              <h3 className="text-base font-semibold text-zinc-900">Confirm Temporary Cache Clear</h3>
              <p className="mt-2 text-xs leading-relaxed text-zinc-600">
                This will purge only the selected temporary cache entries and expired carts, and rebuild dashboard statistics. All permanent customer orders, payments, refunds, complaints, and inventory logs remain untouched.
              </p>
              <div className="mt-5 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setCacheConfirmOpen(false)}
                  className="border border-zinc-300 px-4 py-2 text-xs font-medium text-zinc-700"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleClearCache}
                  className="bg-zinc-900 px-4 py-2 text-xs font-medium text-white"
                >
                  Confirm Clear Temporary Cache
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (section === 'security') {
    return (
      <div className="space-y-6">
        <h2 className="text-lg font-semibold text-zinc-900">Security, Password &amp; Audit Logs</h2>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <form onSubmit={handleChangePassword} className="space-y-3 border border-zinc-200 bg-white p-5">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-zinc-900">
              <Shield className="h-4 w-4" />
              <span>Update Administrator Password (AMINA MALIK)</span>
            </h3>
            <input
              type="password"
              required
              value={curPw}
              onChange={(e) => setCurPw(e.target.value)}
              placeholder="Current Password"
              className="w-full border border-zinc-300 px-3 py-2 text-xs"
            />
            <input
              type="password"
              required
              minLength={8}
              value={newPw}
              onChange={(e) => setNewPw(e.target.value)}
              placeholder="New Password (min 8 characters)"
              className="w-full border border-zinc-300 px-3 py-2 text-xs"
            />
            {pwMsg && <p className="text-xs text-zinc-800">{pwMsg}</p>}
            <button type="submit" className="bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800">
              Update Password
            </button>
          </form>

          <div className="space-y-3 border border-zinc-200 bg-white p-5">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-zinc-900">
                <KeyRound className="h-4 w-4" />
                <span>Two-Factor Authentication (TOTP MFA)</span>
              </h3>
              <span
                className={`text-xs font-semibold ${
                  auditData?.mfaEnabled ? 'text-emerald-700' : 'text-zinc-600'
                }`}
              >
                {auditData?.mfaEnabled ? 'ENABLED' : 'DISABLED'}
              </span>
            </div>

            {auditData?.mfaEnabled ? (
              <form onSubmit={handleDisableMfa} className="space-y-3">
                <p className="text-xs text-zinc-600">
                  Authenticator MFA is active. Unused recovery codes remaining:{' '}
                  <strong className="font-mono text-zinc-900">{auditData.remainingBackupCodes ?? 0}</strong>.
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    type="password"
                    required
                    value={mfaDisablePw}
                    onChange={(e) => setMfaDisablePw(e.target.value)}
                    placeholder="Current Password"
                    className="border border-zinc-300 px-3 py-2 text-xs"
                  />
                  <input
                    type="text"
                    required
                    value={mfaDisableCode}
                    onChange={(e) => setMfaDisableCode(e.target.value)}
                    placeholder="6-digit Authenticator Code"
                    className="border border-zinc-300 px-3 py-2 font-mono text-xs"
                  />
                </div>
                <button
                  type="submit"
                  className="border border-red-300 bg-white px-4 py-2 text-xs font-medium text-red-700 hover:bg-red-50"
                >
                  Disable MFA
                </button>
              </form>
            ) : (
              <div className="space-y-3">
                <p className="text-xs text-zinc-600">
                  Protect AMINA MALIK&apos;s administrator account with an RFC 6238 authenticator app and single-use recovery codes.
                </p>
                {!mfaSetupData ? (
                  <button
                    type="button"
                    onClick={handleStartMfaSetup}
                    className="bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800"
                  >
                    Set Up Authenticator MFA
                  </button>
                ) : (
                  <form onSubmit={handleEnableMfa} className="space-y-3 border-t border-zinc-100 pt-3 text-xs">
                    <div>
                      <div className="font-medium text-zinc-700">Authenticator Secret (Base32):</div>
                      <div className="mt-1 select-all border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 font-mono text-zinc-900">
                        {mfaSetupData.secret}
                      </div>
                    </div>
                    <div>
                      <div className="font-medium text-zinc-700">OTPAuth Provisioning URI:</div>
                      <div className="mt-1 break-all select-all border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 font-mono text-[11px] text-zinc-700">
                        {mfaSetupData.otpAuthUri}
                      </div>
                    </div>
                    <div>
                      <div className="font-medium text-zinc-700">One-Time Recovery Codes (Store Offline):</div>
                      <div className="mt-1 grid grid-cols-2 gap-1.5 border border-zinc-200 bg-zinc-50 p-2 font-mono text-zinc-900">
                        {mfaSetupData.recoveryCodes.map((c) => (
                          <span key={c}>{c}</span>
                        ))}
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        required
                        value={mfaEnableCode}
                        onChange={(e) => setMfaEnableCode(e.target.value)}
                        placeholder="Enter 6-digit code to verify"
                        className="flex-1 border border-zinc-300 px-3 py-2 font-mono text-xs"
                      />
                      <button type="submit" className="bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800">
                        Verify &amp; Enable
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
            {mfaMsg && <p className="text-xs text-zinc-800">{mfaMsg}</p>}
          </div>
        </div>

        {auditData && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="border border-zinc-200 bg-white p-5">
              <h3 className="mb-3 text-sm font-semibold text-zinc-900">Recent Audit Log ({auditData.logs.length})</h3>
              <div className="max-h-96 space-y-2 overflow-y-auto text-xs">
                {auditData.logs.map((l) => (
                  <div key={String(l.id)} className="border-b border-zinc-100 pb-2">
                    <div className="flex justify-between font-medium text-zinc-900">
                      <span className="font-mono">{String(l.action)}</span>
                      <span className="text-zinc-500">{new Date(String(l.created_at)).toLocaleString()}</span>
                    </div>
                    <div className="text-zinc-600">
                      Actor: {String(l.actor)} · Target: {String(l.entity_type)} #{String(l.entity_id)}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="border border-zinc-200 bg-white p-5">
              <h3 className="mb-3 text-sm font-semibold text-zinc-900">Login Attempts &amp; Rate Limiting</h3>
              <div className="max-h-96 space-y-2 overflow-y-auto text-xs">
                {auditData.loginAttempts.map((a) => (
                  <div key={String(a.id)} className="flex justify-between border-b border-zinc-100 pb-2">
                    <span className="font-mono text-zinc-700">
                      {String(a.identifier)} ({String(a.ip_address)})
                    </span>
                    <span className={a.success ? 'text-emerald-700' : 'text-red-600'}>
                      {a.success ? 'SUCCESS' : 'FAILED'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (section === 'health') {
    return (
      <div className="space-y-4">
        <h2 className="text-lg font-semibold text-zinc-900">System Health &amp; Integrations Status</h2>
        {health && (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="border border-zinc-200 bg-white p-5 text-xs space-y-2.5">
              <div className="text-sm font-semibold text-zinc-900">Core Runtime &amp; Database</div>
              <div className="flex justify-between"><span>Administrator Lock</span><span className="font-medium">{health.adminIdentity}</span></div>
              <div className="flex justify-between">
                <span>Two-Factor MFA</span>
                <span className={health.mfaEnabled ? 'font-semibold text-emerald-700' : 'font-medium text-zinc-700'}>
                  {health.mfaEnabled ? 'Active (TOTP)' : 'Not Enabled'}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Session Idle Timeout</span>
                <span className="font-mono">{health.idleTimeoutMinutes ?? 30} minutes</span>
              </div>
              <div className="flex justify-between"><span>Database Engine</span><span className="font-mono">{health.database.engine}</span></div>
              <div className="flex justify-between"><span>SQLite Integrity Check</span><span className="font-mono text-emerald-700">{health.database.integrity}</span></div>
              <div className="flex justify-between"><span>Database Size</span><span className="font-mono">{Math.round(health.database.sizeBytes / 1024)} KB</span></div>
              <div className="flex justify-between">
                <span>Session Signing Secret</span>
                <span className={health.sessionSecretConfigured ? 'font-semibold text-emerald-700' : 'font-semibold text-amber-700'}>
                  {health.sessionSecretConfigured ? 'CONFIGURED' : 'EPHEMERAL (Set SESSION_SECRET)'}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Runtime &amp; Storage</span>
                <span className="font-mono">
                  {health.vercelRuntime ? 'Vercel' : 'Node'} · {health.dbPathMode ?? 'local_disk'}
                </span>
              </div>
              <div className="flex justify-between"><span>Upload Directory</span><span>{health.storagePathReady ? 'Ready' : 'Missing'}</span></div>
              <div className="flex justify-between"><span>Server Uptime</span><span className="font-mono">{health.uptimeSeconds}s</span></div>
              <div className="pt-2 border-t border-zinc-100">
                <button
                  type="button"
                  disabled={backupDownloading}
                  onClick={handleDownloadBackup}
                  className="inline-flex w-full items-center justify-center gap-2 bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:bg-zinc-400"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{backupDownloading ? 'Creating SQLite Snapshot...' : 'Download SQLite Database Backup (.db)'}</span>
                </button>
              </div>
            </div>

            <div className="border border-zinc-200 bg-white p-5 text-xs space-y-2">
              <div className="text-sm font-semibold text-zinc-900">External Service Configuration</div>
              <div className="flex justify-between">
                <span>Payment Gateway (Stripe Secret)</span>
                <span className={health.integrations.stripeConfigured ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                  {health.integrations.stripeConfigured ? 'CONFIGURED' : 'NOT CONFIGURED (Awaiting Key)'}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Stripe Webhook Secret</span>
                <span className={health.integrations.stripeWebhookConfigured ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                  {health.integrations.stripeWebhookConfigured ? 'CONFIGURED' : 'NOT CONFIGURED'}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Email Service (SMTP)</span>
                <span className={health.integrations.smtpConfigured ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                  {health.integrations.smtpConfigured ? `CONFIGURED (${health.integrations.smtpHost})` : 'NOT CONFIGURED (Recorded Locally)'}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (section === 'config') {
    return (
      <form onSubmit={handleSaveConfig} className="max-w-2xl space-y-4 border border-zinc-200 bg-white p-6">
        <div className="flex items-center justify-between border-b border-zinc-200 pb-3">
          <div>
            <h2 className="text-lg font-semibold text-zinc-900">Authorized Storefront &amp; Business Configuration</h2>
            <p className="text-xs text-zinc-500">Controlled exclusively by AMINA MALIK.</p>
          </div>
          {cfgSavedMsg && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {cfgSavedMsg}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">Store Name</label>
            <input
              value={cfgDraft.store_name ?? ''}
              onChange={(e) => setCfgDraft({ ...cfgDraft, store_name: e.target.value })}
              className="w-full border border-zinc-300 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">Announcement Banner Enabled</label>
            <select
              value={cfgDraft.announcement_enabled ?? 'true'}
              onChange={(e) => setCfgDraft({ ...cfgDraft, announcement_enabled: e.target.value })}
              className="w-full border border-zinc-300 bg-white px-3 py-2 text-xs"
            >
              <option value="true">Visible</option>
              <option value="false">Hidden</option>
            </select>
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-zinc-700">Announcement Text</label>
          <input
            value={cfgDraft.announcement_text ?? ''}
            onChange={(e) => setCfgDraft({ ...cfgDraft, announcement_text: e.target.value })}
            className="w-full border border-zinc-300 px-3 py-2 text-xs"
          />
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-zinc-700">Hero Title</label>
          <input
            value={cfgDraft.hero_title ?? ''}
            onChange={(e) => setCfgDraft({ ...cfgDraft, hero_title: e.target.value })}
            className="w-full border border-zinc-300 px-3 py-2 text-xs"
          />
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-zinc-700">Hero Subtitle</label>
          <textarea
            rows={2}
            value={cfgDraft.hero_subtitle ?? ''}
            onChange={(e) => setCfgDraft({ ...cfgDraft, hero_subtitle: e.target.value })}
            className="w-full border border-zinc-300 px-3 py-2 text-xs"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">Delivery Fee (cents)</label>
            <input
              type="number"
              value={cfgDraft.delivery_fee_cents ?? '1800'}
              onChange={(e) => setCfgDraft({ ...cfgDraft, delivery_fee_cents: e.target.value })}
              className="w-full border border-zinc-300 px-3 py-2 font-mono text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">Free Shipping Threshold (cents)</label>
            <input
              type="number"
              value={cfgDraft.free_shipping_threshold_cents ?? '25000'}
              onChange={(e) => setCfgDraft({ ...cfgDraft, free_shipping_threshold_cents: e.target.value })}
              className="w-full border border-zinc-300 px-3 py-2 font-mono text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">Automatic Order Archiving Rule</label>
            <select
              value={cfgDraft.auto_archive_rule ?? 'on_delivered'}
              onChange={(e) => setCfgDraft({ ...cfgDraft, auto_archive_rule: e.target.value })}
              className="w-full border border-zinc-300 bg-white px-3 py-2 text-xs"
            >
              <option value="on_delivered">Archive on Delivered (Recommended)</option>
              <option value="on_confirmed">Archive Immediately on Confirmation</option>
              <option value="manual">Manual Archiving Only</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">Instagram URL</label>
            <input
              type="url"
              value={cfgDraft.social_instagram ?? ''}
              onChange={(e) => setCfgDraft({ ...cfgDraft, social_instagram: e.target.value })}
              placeholder="https://instagram.com/..."
              className="w-full border border-zinc-300 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">Pinterest URL</label>
            <input
              type="url"
              value={cfgDraft.social_pinterest ?? ''}
              onChange={(e) => setCfgDraft({ ...cfgDraft, social_pinterest: e.target.value })}
              placeholder="https://pinterest.com/..."
              className="w-full border border-zinc-300 px-3 py-2 text-xs"
            />
          </div>
        </div>

        <button type="submit" className="bg-zinc-900 px-5 py-2.5 text-xs font-medium text-white hover:bg-zinc-800">
          Save Business Configuration
        </button>
      </form>
    );
  }

  return (
    <div className="border border-zinc-200 bg-white p-6 text-xs text-zinc-500">
      <FileText className="mb-2 h-5 w-5" />
      Select a module from the sidebar.
    </div>
  );
};
