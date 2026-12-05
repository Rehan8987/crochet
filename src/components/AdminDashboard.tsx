import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BarChart3,
  Bell,
  Boxes,
  Check,
  CreditCard,
  Database,
  FileSpreadsheet,
  FolderOpen,
  LayoutDashboard,
  Layers,
  Lock,
  LogOut,
  Menu,
  MessageSquare,
  Package,
  Palette,
  Plus,
  RotateCcw,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Sliders,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { apiRequest, formatCurrency, parseStringList, parseVariants, setAdminToken } from '../api';
import { AdminUser, AvailabilityType, Category, Order, Payment, Product, ProductDesign, Ticket } from '../types';
import { AdminOpsPanels, AdminSection } from './AdminOpsPanels';

interface Props {
  adminUser: AdminUser | null;
  onAdminAuth: (admin: AdminUser | null) => void;
  onExitAdmin: () => void;
  onStoreChanged: () => void;
}

const NAV_ITEMS: Array<{ id: AdminSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'products', label: 'Products', icon: Package },
  { id: 'categories', label: 'Product Categories', icon: Layers },
  { id: 'designs', label: 'Product Designs', icon: Palette },
  { id: 'customers', label: 'Customers', icon: Users },
  { id: 'active_orders', label: 'Active Orders', icon: ShoppingCart },
  { id: 'archived_orders', label: 'Archived Orders', icon: Archive },
  { id: 'payments', label: 'Payments', icon: CreditCard },
  { id: 'inventory', label: 'Inventory', icon: Boxes },
  { id: 'alerts', label: 'Inventory Alerts', icon: AlertTriangle },
  { id: 'complaints', label: 'Complaints', icon: MessageSquare },
  { id: 'tickets', label: 'Support Tickets', icon: MessageSquare },
  { id: 'customer_records', label: 'Customer Records', icon: FileSpreadsheet },
  { id: 'reports', label: 'Automated Reports', icon: BarChart3 },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'files', label: 'File Management', icon: FolderOpen },
  { id: 'cache', label: 'Cache Management', icon: Database },
  { id: 'security', label: 'Security & Audit Logs', icon: ShieldCheck },
  { id: 'health', label: 'System Health', icon: Sliders },
  { id: 'config', label: 'Configuration', icon: Settings },
];

export const AdminDashboard: React.FC<Props> = ({ adminUser, onAdminAuth, onExitAdmin, onStoreChanged }) => {
  const [authStatus, setAuthStatus] = useState<{
    initialized: boolean;
    envConfigured: boolean;
    mustChangePassword: boolean;
    sessionSecretConfigured?: boolean;
    vercelRuntime?: boolean;
    ephemeralStorageWarning?: boolean;
  } | null>(null);
  const [authStatusError, setAuthStatusError] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [forceNewPassword, setForceNewPassword] = useState('');
  const [mfaChallengeToken, setMfaChallengeToken] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [authError, setAuthError] = useState('');
  const [loadingAuth, setLoadingAuth] = useState(false);

  const [section, setSection] = useState<AdminSection>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Core module state
  const [overview, setOverview] = useState<{
    stats: Record<string, number>;
    recentActivity: Array<Record<string, unknown>>;
    recentOrders: Array<Record<string, unknown>>;
  } | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [designs, setDesigns] = useState<ProductDesign[]>([]);
  const [customers, setCustomers] = useState<Array<Record<string, unknown>>>([]);
  const [activeOrders, setActiveOrders] = useState<Order[]>([]);
  const [archivedOrders, setArchivedOrders] = useState<Order[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [inventory, setInventory] = useState<Array<Record<string, unknown>>>([]);
  const [alerts, setAlerts] = useState<Array<Record<string, unknown>>>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [customerRecords, setCustomerRecords] = useState<Array<Record<string, unknown>>>([]);
  const [reportData, setReportData] = useState<{
    category: string;
    period: string;
    headers: string[];
    rows: unknown[][];
    generatedAt: string;
  } | null>(null);
  const [analytics, setAnalytics] = useState<{
    salesByDate: Array<{ day: string; orders_count: number; revenue_cents: number }>;
    bestSelling: Array<{ product_name: string; product_sku: string; units_sold: number; revenue_cents: number }>;
    paymentBreakdown: Array<{ status: string; method: string; count: number; amount_cents: number }>;
    ticketVolume: Array<{ type: string; status: string; count: number }>;
  } | null>(null);
  const [notifications, setNotifications] = useState<Array<Record<string, unknown>>>([]);
  const [files, setFiles] = useState<Array<Record<string, unknown>>>([]);
  const [cacheInfo, setCacheInfo] = useState<{ temporary: Record<string, number>; permanentCounts: Record<string, number> } | null>(null);
  const [auditData, setAuditData] = useState<{
    logs: Array<Record<string, unknown>>;
    loginAttempts: Array<Record<string, unknown>>;
    activeSessions: Array<Record<string, unknown>>;
    mfaEnabled?: boolean;
    remainingBackupCodes?: number;
  } | null>(null);
  const [health, setHealth] = useState<{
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
  } | null>(null);
  const [config, setConfig] = useState<Record<string, string>>({});

  // Product editor state
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [prodFormOpen, setProdFormOpen] = useState(false);
  const [pName, setPName] = useState('');
  const [pSku, setPSku] = useState('');
  const [pDesc, setPDesc] = useState('');
  const [pPriceDollars, setPPriceDollars] = useState('0.00');
  const [pStock, setPStock] = useState('10');
  const [pThreshold, setPThreshold] = useState('10');
  const [pCatId, setPCatId] = useState('');
  const [pDesignId, setPDesignId] = useState('');
  const [pImageUrl, setPImageUrl] = useState('/src/assets/images/crochet_tote_bag_1796502422392.jpg');
  const [pVariants, setPVariants] = useState('Standard');
  const [pMaterials, setPMaterials] = useState('100% Combed Organic Cotton Yarn');
  const [pDimensions, setPDimensions] = useState('');
  const [pColors, setPColors] = useState('Sage & Cream, Natural Ivory');
  const [pSizes, setPSizes] = useState('One Size');
  const [pCare, setPCare] = useState('Gentle hand wash cold; reshape and dry flat.');
  const [pAvailabilityType, setPAvailabilityType] = useState<AvailabilityType>('ready_made');
  const [pPrepTime, setPPrepTime] = useState('Ready to ship · Dispatches in 1–2 business days');
  const [pGallery, setPGallery] = useState('');
  const [pPublished, setPPublished] = useState(true);
  const [pAvailable, setPAvailable] = useState(true);
  const [pFeatured, setPFeatured] = useState(false);
  const [deleteProdConfirm, setDeleteProdConfirm] = useState<Product | null>(null);

  // Category & Design creation
  const [catName, setCatName] = useState('');
  const [catDesc, setCatDesc] = useState('');
  const [dsnName, setDsnName] = useState('');
  const [dsnCode, setDsnCode] = useState('');
  const [dsnDesc, setDsnDesc] = useState('');

  // Order search
  const [orderSearch, setOrderSearch] = useState('');

  // Inventory adjust inputs
  const [stockDeltaMap, setStockDeltaMap] = useState<Record<number, string>>({});
  const [thresholdMap, setThresholdMap] = useState<Record<number, string>>({});

  const loadAuthStatus = useCallback(async () => {
    try {
      setAuthStatusError('');
      const s = await apiRequest<{
        initialized: boolean;
        envConfigured: boolean;
        mustChangePassword: boolean;
        sessionSecretConfigured?: boolean;
        vercelRuntime?: boolean;
        ephemeralStorageWarning?: boolean;
      }>('/api/auth/admin/status');
      setAuthStatus(s);
    } catch (err) {
      setAuthStatusError(
        err instanceof Error
          ? err.message
          : 'Unable to reach the backend authentication service.'
      );
    }
  }, []);

  const loadAllAdminData = useCallback(async () => {
    if (!adminUser || adminUser.mustChangePassword) return;
    try {
      const [
        ov,
        prods,
        cats,
        dsns,
        custs,
        actOrds,
        arcOrds,
        pays,
        inv,
        alrts,
        tkts,
        recs,
        rep,
        ana,
        notifs,
        fls,
        cch,
        aud,
        hlth,
        cfg,
      ] = await Promise.all([
        apiRequest<typeof overview>('/api/admin/overview', { auth: 'admin' }),
        apiRequest<{ products: Product[] }>('/api/admin/products', { auth: 'admin' }),
        apiRequest<{ categories: Category[] }>('/api/admin/categories', { auth: 'admin' }),
        apiRequest<{ designs: ProductDesign[] }>('/api/admin/designs', { auth: 'admin' }),
        apiRequest<{ customers: Array<Record<string, unknown>> }>('/api/admin/customers', { auth: 'admin' }),
        apiRequest<{ orders: Order[] }>(`/api/admin/orders?archived=false&search=${encodeURIComponent(orderSearch)}`, { auth: 'admin' }),
        apiRequest<{ orders: Order[] }>(`/api/admin/orders?archived=true&search=${encodeURIComponent(orderSearch)}`, { auth: 'admin' }),
        apiRequest<{ payments: Payment[] }>('/api/admin/payments', { auth: 'admin' }),
        apiRequest<{ inventory: Array<Record<string, unknown>> }>('/api/admin/inventory', { auth: 'admin' }),
        apiRequest<{ alerts: Array<Record<string, unknown>> }>('/api/admin/alerts', { auth: 'admin' }),
        apiRequest<{ tickets: Ticket[] }>('/api/admin/tickets', { auth: 'admin' }),
        apiRequest<{ records: Array<Record<string, unknown>> }>('/api/admin/customer-records', { auth: 'admin' }),
        apiRequest<typeof reportData>('/api/admin/reports?category=orders&period=all', { auth: 'admin' }),
        apiRequest<typeof analytics>('/api/admin/analytics', { auth: 'admin' }),
        apiRequest<{ notifications: Array<Record<string, unknown>> }>('/api/admin/notifications', { auth: 'admin' }),
        apiRequest<{ files: Array<Record<string, unknown>> }>('/api/admin/files', { auth: 'admin' }),
        apiRequest<typeof cacheInfo>('/api/admin/cache', { auth: 'admin' }),
        apiRequest<typeof auditData>('/api/admin/audit-logs', { auth: 'admin' }),
        apiRequest<typeof health>('/api/admin/system-health', { auth: 'admin' }),
        apiRequest<{ config: Record<string, string> }>('/api/admin/config', { auth: 'admin' }),
      ]);
      setOverview(ov);
      setProducts(prods.products);
      setCategories(cats.categories);
      setDesigns(dsns.designs);
      setCustomers(custs.customers);
      setActiveOrders(actOrds.orders);
      setArchivedOrders(arcOrds.orders);
      setPayments(pays.payments);
      setInventory(inv.inventory);
      setAlerts(alrts.alerts);
      setTickets(tkts.tickets);
      setCustomerRecords(recs.records);
      setReportData(rep);
      setAnalytics(ana);
      setNotifications(notifs.notifications);
      setFiles(fls.files);
      setCacheInfo(cch);
      setAuditData(aud);
      setHealth(hlth);
      setConfig(cfg.config);
    } catch {
      // ignore if unauthorized
    }
  }, [adminUser, orderSearch]);

  useEffect(() => {
    void loadAuthStatus();
  }, [loadAuthStatus]);

  useEffect(() => {
    void loadAllAdminData();
  }, [loadAllAdminData]);

  async function handleAdminLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    setLoadingAuth(true);
    try {
      const res = await apiRequest<{
        token?: string;
        admin?: AdminUser;
        mfaRequired?: boolean;
        challengeToken?: string;
      }>('/api/auth/admin/login', {
        method: 'POST',
        body: { password: loginPassword },
      });
      if (res.mfaRequired && res.challengeToken) {
        setMfaChallengeToken(res.challengeToken);
        setMfaCode('');
        return;
      }
      if (res.token && res.admin) {
        setAdminToken(res.token);
        onAdminAuth(res.admin);
        setLoginPassword('');
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Login failed.');
    } finally {
      setLoadingAuth(false);
    }
  }

  async function handleVerifyMfa(e: React.FormEvent) {
    e.preventDefault();
    if (!mfaChallengeToken) return;
    setAuthError('');
    setLoadingAuth(true);
    try {
      const res = await fetch('/api/auth/admin/verify-mfa', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${mfaChallengeToken}`,
        },
        body: JSON.stringify({ code: mfaCode }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        token?: string;
        admin?: AdminUser;
        error?: string;
      };
      if (!res.ok || !data.token || !data.admin) {
        throw new Error(data.error || 'MFA verification failed.');
      }
      setAdminToken(data.token);
      onAdminAuth(data.admin);
      setMfaChallengeToken(null);
      setMfaCode('');
      setLoginPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'MFA verification failed.');
    } finally {
      setLoadingAuth(false);
    }
  }

  async function handleFirstRunClaim(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    setLoadingAuth(true);
    try {
      const res = await apiRequest<{ token: string; admin: AdminUser }>('/api/auth/admin/bootstrap', {
        method: 'POST',
        body: { password: setupPassword },
      });
      setAdminToken(res.token);
      onAdminAuth(res.admin);
      setSetupPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Setup failed.');
    } finally {
      setLoadingAuth(false);
    }
  }

  async function handleForcePasswordChange(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    try {
      await apiRequest('/api/auth/admin/change-password', {
        method: 'POST',
        auth: 'admin',
        body: { currentPassword: loginPassword, newPassword: forceNewPassword },
      });
      if (adminUser) {
        onAdminAuth({ ...adminUser, mustChangePassword: false });
      }
      setLoginPassword('');
      setForceNewPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to update password.');
    }
  }

  function openNewProductForm() {
    setEditingProduct(null);
    setPName('');
    setPSku('');
    setPDesc('');
    setPPriceDollars('68.00');
    setPStock('12');
    setPThreshold('5');
    setPCatId(categories[0] ? String(categories[0].id) : '');
    setPDesignId(designs[0] ? String(designs[0].id) : '');
    setPImageUrl('/src/assets/images/crochet_tote_bag_1796502422392.jpg');
    setPVariants('Standard');
    setPMaterials('100% Combed Organic Cotton Yarn');
    setPDimensions('');
    setPColors('Sage & Cream, Natural Ivory');
    setPSizes('One Size');
    setPCare('Gentle hand wash cold; reshape and dry flat.');
    setPAvailabilityType('ready_made');
    setPPrepTime('Ready to ship · Dispatches in 1–2 business days');
    setPGallery('');
    setPPublished(true);
    setPAvailable(true);
    setPFeatured(false);
    setProdFormOpen(true);
  }

  function openEditProductForm(p: Product) {
    setEditingProduct(p);
    setPName(p.name);
    setPSku(p.sku);
    setPDesc(p.description);
    setPPriceDollars((p.price_cents / 100).toFixed(2));
    setPStock(String(p.stock_qty));
    setPThreshold(String(p.low_stock_threshold ?? 5));
    setPCatId(p.category_id ? String(p.category_id) : '');
    setPDesignId(p.design_id ? String(p.design_id) : '');
    setPImageUrl(p.image_url);
    setPVariants(parseVariants(p.variants_json).join(', '));
    setPMaterials(p.materials ?? '');
    setPDimensions(p.dimensions ?? '');
    setPColors(parseStringList(p.colors_json).join(', '));
    setPSizes(parseStringList(p.sizes_json).join(', '));
    setPCare(p.care_instructions ?? '');
    setPAvailabilityType(p.availability_type ?? 'ready_made');
    setPPrepTime(p.preparation_time ?? '');
    setPGallery(parseStringList(p.gallery_json).join(', '));
    setPPublished(p.is_published === 1);
    setPAvailable(p.is_available === 1);
    setPFeatured(p.is_featured === 1);
    setProdFormOpen(true);
  }

  async function handleSaveProduct(e: React.FormEvent) {
    e.preventDefault();
    const priceCents = Math.round(Number(pPriceDollars) * 100);
    const payload = {
      name: pName,
      sku: pSku,
      description: pDesc,
      priceCents,
      stockQty: Number(pStock),
      lowStockThreshold: Number(pThreshold),
      categoryId: pCatId ? Number(pCatId) : null,
      designId: pDesignId ? Number(pDesignId) : null,
      imageUrl: pImageUrl,
      variantsText: pVariants,
      materials: pMaterials,
      dimensions: pDimensions,
      colorsText: pColors,
      sizesText: pSizes,
      careInstructions: pCare,
      availabilityType: pAvailabilityType,
      preparationTime: pPrepTime,
      galleryText: pGallery.trim() || pImageUrl,
      isPublished: pPublished,
      isAvailable: pAvailable,
      isFeatured: pFeatured,
    };

    if (editingProduct) {
      await apiRequest(`/api/admin/products/${editingProduct.id}`, {
        method: 'PUT',
        auth: 'admin',
        body: payload,
      });
    } else {
      await apiRequest('/api/admin/products', {
        method: 'POST',
        auth: 'admin',
        body: payload,
      });
    }
    setProdFormOpen(false);
    onStoreChanged();
    await loadAllAdminData();
  }

  async function handleProductImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('category', 'product_image');
    fd.append('file', file);
    const res = await apiRequest<{ file: { url: string } }>('/api/uploads', {
      method: 'POST',
      auth: 'admin',
      body: fd,
      isFormData: true,
    });
    setPImageUrl(res.file.url);
  }

  // Unauthenticated or First-Run Setup Gate
  if (!adminUser) {
    return (
      <div className="min-h-screen bg-zinc-50 px-6 py-16">
        <div className="mx-auto max-w-md border border-zinc-200 bg-white p-8 shadow-sm">
          <div className="mb-6 flex items-center justify-between border-b border-zinc-200 pb-4">
            <div>
              <div className="text-xs font-medium text-zinc-500">Single-Administrator Console</div>
              <h1 className="font-display text-2xl font-semibold text-zinc-900">AMINA MALIK</h1>
            </div>
            <Lock className="h-5 w-5 text-zinc-700" />
          </div>

          {authStatusError && (
            <div className="mb-4 border border-red-200 bg-red-50 p-3 text-xs text-red-800" role="alert">
              <strong>Backend Authentication Unavailable:</strong> {authStatusError}
            </div>
          )}

          {authStatus?.vercelRuntime && !authStatus.sessionSecretConfigured && (
            <div className="mb-4 border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <strong>Deployment Configuration Notice:</strong> Set <code>SESSION_SECRET</code> and{' '}
              <code>ADMIN_INITIAL_PASSWORD</code> in Vercel Production Environment Variables so admin sessions persist across serverless instances.
            </div>
          )}

          {authStatus && !authStatus.initialized && !authStatus.envConfigured ? (
            <form onSubmit={handleFirstRunClaim} className="space-y-4">
              <div className="border border-zinc-200 bg-zinc-50 p-3 text-xs text-zinc-700">
                First-run setup: Set the initial administrator password for <strong>AMINA MALIK</strong>. This one-time setup locks immediately once saved.
              </div>
              <div>
                <label htmlFor="admin-setup-pw" className="mb-1 block text-xs font-medium text-zinc-700">
                  Set Administrator Password (min 8 characters)
                </label>
                <input
                  id="admin-setup-pw"
                  type="password"
                  required
                  minLength={8}
                  value={setupPassword}
                  onChange={(e) => setSetupPassword(e.target.value)}
                  className="w-full border border-zinc-300 px-3 py-2.5 text-sm focus:border-zinc-900 focus:outline-none"
                />
              </div>
              {authError && (
                <p className="border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
                  {authError}
                </p>
              )}
              <button
                type="submit"
                disabled={loadingAuth}
                className="w-full bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-zinc-800"
              >
                {loadingAuth ? 'Securing Account...' : 'Initialize AMINA MALIK Access'}
              </button>
            </form>
          ) : mfaChallengeToken ? (
            <form onSubmit={handleVerifyMfa} className="space-y-4">
              <div className="border border-zinc-200 bg-zinc-50 p-3 text-xs text-zinc-700">
                Two-Factor Authentication is enabled for <strong>AMINA MALIK</strong>. Enter the 6-digit code from your authenticator app or a recovery code.
              </div>
              <div>
                <label htmlFor="admin-mfa-code" className="mb-1 block text-xs font-medium text-zinc-700">
                  Authenticator / Recovery Code
                </label>
                <input
                  id="admin-mfa-code"
                  type="text"
                  required
                  autoFocus
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="6-digit code or XXXX-XXXX"
                  className="w-full border border-zinc-300 px-3 py-2.5 font-mono text-sm focus:border-zinc-900 focus:outline-none"
                />
              </div>
              {authError && (
                <p className="border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
                  {authError}
                </p>
              )}
              <button
                type="submit"
                disabled={loadingAuth}
                className="w-full bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-zinc-800"
              >
                {loadingAuth ? 'Verifying Code...' : 'Verify MFA & Sign In'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMfaChallengeToken(null);
                  setMfaCode('');
                  setAuthError('');
                }}
                className="w-full border border-zinc-200 bg-white px-4 py-2 text-xs font-medium text-zinc-600 hover:bg-zinc-50"
              >
                Use Different Credential
              </button>
            </form>
          ) : (
            <form onSubmit={handleAdminLogin} className="space-y-4">
              <div>
                <label htmlFor="admin-login-pw" className="mb-1 block text-xs font-medium text-zinc-700">
                  Administrator Password for AMINA MALIK
                </label>
                <input
                  id="admin-login-pw"
                  type="password"
                  required
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="Enter administrator password"
                  className="w-full border border-zinc-300 px-3 py-2.5 text-sm focus:border-zinc-900 focus:outline-none"
                />
              </div>
              {authError && (
                <p className="border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
                  {authError}
                </p>
              )}
              <button
                type="submit"
                disabled={loadingAuth}
                className="w-full bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-zinc-800"
              >
                {loadingAuth ? 'Verifying...' : 'Sign In as AMINA MALIK'}
              </button>
            </form>
          )}

          <button
            type="button"
            onClick={onExitAdmin}
            className="mt-5 w-full border border-zinc-200 bg-white px-4 py-2 text-xs font-medium text-zinc-600 hover:bg-zinc-50"
          >
            Return to Storefront
          </button>
        </div>
      </div>
    );
  }

  // Forced initial password change gate
  if (adminUser.mustChangePassword) {
    return (
      <div className="min-h-screen bg-zinc-50 px-6 py-16">
        <form onSubmit={handleForcePasswordChange} className="mx-auto max-w-md space-y-4 border border-zinc-200 bg-white p-8 shadow-sm">
          <h1 className="font-display text-xl font-semibold text-zinc-900">Required Initial Password Change</h1>
          <p className="text-xs text-zinc-600">
            AMINA MALIK must replace the initial provisioned password before accessing the administration console.
          </p>
          <div>
            <label htmlFor="admin-cur-initial-pw" className="mb-1 block text-xs font-medium text-zinc-700">
              Current Initial Password
            </label>
            <input
              id="admin-cur-initial-pw"
              type="password"
              required
              value={loginPassword}
              onChange={(e) => setLoginPassword(e.target.value)}
              placeholder="Re-enter initial password"
              className="w-full border border-zinc-300 px-3 py-2.5 text-sm"
            />
          </div>
          <div>
            <label htmlFor="admin-new-strong-pw" className="mb-1 block text-xs font-medium text-zinc-700">
              New Strong Password (min 8 characters)
            </label>
            <input
              id="admin-new-strong-pw"
              type="password"
              required
              minLength={8}
              value={forceNewPassword}
              onChange={(e) => setForceNewPassword(e.target.value)}
              placeholder="Choose a new password"
              className="w-full border border-zinc-300 px-3 py-2.5 text-sm"
            />
          </div>
          {authError && (
            <p className="border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
              {authError}
            </p>
          )}
          <button type="submit" className="w-full bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-zinc-800">
            Update Password &amp; Enter Dashboard
          </button>
          <button
            type="button"
            onClick={async () => {
              await apiRequest('/api/auth/admin/logout', { method: 'POST', auth: 'admin' }).catch(() => undefined);
              setAdminToken(null);
              onAdminAuth(null);
              setLoginPassword('');
              setForceNewPassword('');
            }}
            className="w-full border border-zinc-200 bg-white px-4 py-2 text-xs font-medium text-zinc-600 hover:bg-zinc-50"
          >
            Sign Out
          </button>
        </form>
      </div>
    );
  }

  const renderOrderTable = (ordersList: Order[], isArchivedView: boolean) => (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-zinc-900">
          {isArchivedView ? 'Archived Orders' : 'Active Orders'} ({ordersList.length})
        </h2>
        <input
          value={orderSearch}
          onChange={(e) => setOrderSearch(e.target.value)}
          placeholder="Search order ref, customer, phone..."
          className="border border-zinc-300 bg-white px-3 py-2 text-xs"
        />
      </div>
      {ordersList.length === 0 ? (
        <div className="border border-zinc-200 bg-white p-8 text-center text-xs text-zinc-500">
          No {isArchivedView ? 'archived' : 'active'} orders matching filter.
        </div>
      ) : (
        <div className="space-y-3">
          {ordersList.map((o) => (
            <div key={o.id} className="border border-zinc-200 bg-white p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 pb-3">
                <div>
                  <span className="font-mono text-sm font-semibold text-zinc-900">{o.order_ref}</span>
                  <span className="mx-2 text-zinc-300">|</span>
                  <span className="font-medium text-zinc-800">{o.customer_name}</span>
                  <span className="ml-2 text-zinc-500">{o.customer_phone} · {o.city}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-semibold tabular-nums text-zinc-900">
                    {formatCurrency(o.total_cents)}
                  </span>
                  <select
                    aria-label={`Order status for ${o.order_ref}`}
                    value={o.order_status}
                    onChange={async (e) => {
                      await apiRequest(`/api/admin/orders/${o.id}/status`, {
                        method: 'PATCH',
                        auth: 'admin',
                        body: { orderStatus: e.target.value },
                      });
                      await loadAllAdminData();
                    }}
                    className="border border-zinc-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="pending">Pending</option>
                    <option value="confirmed">Confirmed</option>
                    <option value="processing">Processing</option>
                    <option value="shipped">Shipped</option>
                    <option value="delivered">Delivered</option>
                    <option value="cancelled">Cancelled</option>
                    <option value="returned">Returned</option>
                  </select>
                  {isArchivedView ? (
                    <button
                      type="button"
                      onClick={async () => {
                        await apiRequest(`/api/admin/orders/${o.id}/unarchive`, { method: 'POST', auth: 'admin' });
                        await loadAllAdminData();
                      }}
                      className="inline-flex items-center gap-1 border border-zinc-300 px-2.5 py-1.5 text-zinc-700 hover:bg-zinc-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Restore to Active</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={async () => {
                        await apiRequest(`/api/admin/orders/${o.id}/archive`, { method: 'POST', auth: 'admin' });
                        await loadAllAdminData();
                      }}
                      className="inline-flex items-center gap-1 border border-zinc-300 px-2.5 py-1.5 text-zinc-700 hover:bg-zinc-50"
                    >
                      <Archive className="h-3 w-3" />
                      <span>Archive</span>
                    </button>
                  )}
                </div>
              </div>
              <div className="mt-2.5 flex flex-wrap justify-between gap-2 text-zinc-600">
                <div>
                  {(o.items ?? []).map((it) => (
                    <span key={it.id} className="mr-3 inline-block">
                      {it.product_name} ({it.variant_label}) × {it.quantity}
                    </span>
                  ))}
                </div>
                <div className="uppercase">
                  Payment: {o.payment_method} · <strong>{o.payment_status}</strong>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div className="flex min-h-screen bg-zinc-50 text-zinc-900">
      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 shrink-0 border-r border-zinc-200 bg-white transition-transform lg:static lg:translate-x-0 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-4">
          <div>
            <div className="text-xs text-zinc-500">Administrator</div>
            <div className="font-display text-base font-semibold text-zinc-900">AMINA MALIK</div>
          </div>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation"
            className="lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="max-h-[calc(100vh-130px)] overflow-y-auto p-3 space-y-0.5" aria-label="Admin Modules">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSection(item.id);
                  setMobileNavOpen(false);
                }}
                className={`flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs font-medium whitespace-nowrap transition-colors ${
                  active ? 'bg-zinc-900 text-white' : 'text-zinc-700 hover:bg-zinc-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-zinc-200 p-3 flex gap-2">
          <button
            type="button"
            onClick={onExitAdmin}
            className="flex-1 border border-zinc-300 bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
          >
            Storefront
          </button>
          <button
            type="button"
            onClick={async () => {
              await apiRequest('/api/auth/admin/logout', { method: 'POST', auth: 'admin' });
              setAdminToken(null);
              onAdminAuth(null);
            }}
            aria-label="Sign out"
            className="inline-flex items-center justify-center border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-700 hover:bg-zinc-50"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0">
        <header className="flex items-center justify-between border-b border-zinc-200 bg-white px-6 py-3.5 no-print">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open admin menu"
              className="border border-zinc-200 p-2 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <span className="text-xs text-zinc-500">
              Maison Apex Admin <span className="mx-1">/</span>{' '}
              <strong className="font-semibold text-zinc-900">
                {NAV_ITEMS.find((i) => i.id === section)?.label}
              </strong>
            </span>
          </div>
          <div className="text-xs font-medium text-zinc-700">Sole Admin: AMINA MALIK</div>
        </header>

        <main className="p-6">
          {section === 'overview' && overview && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                {[
                  ['Total Customers', overview.stats.totalCustomers],
                  ['Total Orders', overview.stats.totalOrders],
                  ['Active Orders', overview.stats.activeOrders],
                  ['Archived Orders', overview.stats.archivedOrders],
                  ['Total Sales', formatCurrency(overview.stats.totalSalesCents)],
                  ['Confirmed Payments', formatCurrency(overview.stats.confirmedPaymentsCents)],
                  ['Pending Payments', formatCurrency(overview.stats.pendingPaymentsCents)],
                  ['Low-Stock Products', overview.stats.lowStockProducts],
                  ['Out-of-Stock Products', overview.stats.outOfStockProducts],
                  ['Open Complaints', overview.stats.openComplaints],
                  ['Open Support Tickets', overview.stats.openSupportTickets],
                  ['Unread Stock Alerts', overview.stats.unreadAlerts],
                ].map(([label, value]) => (
                  <div key={String(label)} className="border border-zinc-200 bg-white p-4">
                    <div className="text-xs text-zinc-500">{label}</div>
                    <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-zinc-900">{value}</div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <div className="border border-zinc-200 bg-white p-5">
                  <h3 className="mb-3 text-sm font-semibold text-zinc-900">Recent Orders</h3>
                  <div className="divide-y divide-zinc-100 text-xs">
                    {overview.recentOrders.map((o) => (
                      <div key={String(o.id)} className="flex justify-between py-2.5">
                        <div>
                          <span className="font-mono font-semibold text-zinc-900">{String(o.order_ref)}</span>
                          <span className="ml-2 text-zinc-600">{String(o.customer_name)}</span>
                        </div>
                        <div className="font-mono tabular-nums text-zinc-800">
                          {formatCurrency(Number(o.total_cents))} · {String(o.order_status)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="border border-zinc-200 bg-white p-5">
                  <h3 className="mb-3 text-sm font-semibold text-zinc-900">Recent Business Activity</h3>
                  <div className="divide-y divide-zinc-100 text-xs">
                    {overview.recentActivity.map((a) => (
                      <div key={String(a.id)} className="flex justify-between py-2.5">
                        <span className="font-mono text-zinc-800">
                          {String(a.action)} · #{String(a.entity_id)}
                        </span>
                        <span className="text-zinc-500">{new Date(String(a.created_at)).toLocaleTimeString()}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {section === 'products' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-semibold text-zinc-900">Storefront Product Catalogue ({products.length})</h2>
                <button
                  type="button"
                  onClick={openNewProductForm}
                  className="inline-flex items-center gap-2 bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add New Product</span>
                </button>
              </div>

              <div className="overflow-x-auto border border-zinc-200 bg-white">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-600">
                    <tr>
                      <th className="px-3 py-2.5 font-semibold">Product</th>
                      <th className="px-3 py-2.5 font-semibold">SKU</th>
                      <th className="px-3 py-2.5 font-semibold">Category</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Price</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Stock</th>
                      <th className="px-3 py-2.5 font-semibold">Status</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {products.map((p) => (
                      <tr key={p.id} className="hover:bg-zinc-50">
                        <td className="px-3 py-2.5 font-medium text-zinc-900">
                          <div className="flex items-center gap-2.5">
                            <img src={p.image_url} alt={p.name} className="h-9 w-9 border border-zinc-200 object-cover" />
                            <span>{p.name}</span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-zinc-600">{p.sku}</td>
                        <td className="px-3 py-2.5 text-zinc-600">{p.category_name || '-'}</td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-900">
                          {formatCurrency(p.price_cents)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-800">{p.stock_qty}</td>
                        <td className="px-3 py-2.5">
                          {p.is_published ? 'Published' : 'Unpublished'} · {p.is_available ? 'Available' : 'Unavailable'}
                        </td>
                        <td className="px-3 py-2.5 text-right space-x-2 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => openEditProductForm(p)}
                            className="border border-zinc-300 px-2.5 py-1 text-zinc-800 hover:bg-zinc-100"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await apiRequest(`/api/admin/products/${p.id}`, {
                                method: 'PUT',
                                auth: 'admin',
                                body: { isPublished: !p.is_published },
                              });
                              onStoreChanged();
                              await loadAllAdminData();
                            }}
                            className="border border-zinc-300 px-2.5 py-1 text-zinc-800 hover:bg-zinc-100"
                          >
                            {p.is_published ? 'Unpublish' : 'Publish'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteProdConfirm(p)}
                            className="border border-red-200 px-2.5 py-1 text-red-700 hover:bg-red-50"
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {prodFormOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/40 p-4" role="dialog" aria-modal="true">
                  <form
                    onSubmit={handleSaveProduct}
                    className="max-h-[90vh] w-full max-w-xl overflow-y-auto border border-zinc-200 bg-white p-6 shadow-xl space-y-3"
                  >
                    <div className="flex items-center justify-between border-b border-zinc-200 pb-3">
                      <h3 className="text-base font-semibold text-zinc-900">
                        {editingProduct ? `Edit Product: ${editingProduct.name}` : 'Add New Storefront Product'}
                      </h3>
                      <button type="button" onClick={() => setProdFormOpen(false)} aria-label="Close modal">
                        <X className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-700">Product Name *</label>
                        <input
                          required
                          value={pName}
                          onChange={(e) => setPName(e.target.value)}
                          className="w-full border border-zinc-300 px-3 py-2 text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-700">SKU</label>
                        <input
                          value={pSku}
                          onChange={(e) => setPSku(e.target.value)}
                          placeholder="Auto-generated if empty"
                          className="w-full border border-zinc-300 px-3 py-2 font-mono text-xs"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-700">Description</label>
                      <textarea
                        rows={2}
                        value={pDesc}
                        onChange={(e) => setPDesc(e.target.value)}
                        className="w-full border border-zinc-300 px-3 py-2 text-xs"
                      />
                    </div>

                    <div className="grid grid-cols-3 gap-3">
                      <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-700">Price ($ USD) *</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          required
                          value={pPriceDollars}
                          onChange={(e) => setPPriceDollars(e.target.value)}
                          className="w-full border border-zinc-300 px-3 py-2 font-mono text-xs"
                        />
                      </div>
                      {!editingProduct && (
                        <div>
                          <label className="mb-1 block text-xs font-medium text-zinc-700">Initial Stock</label>
                          <input
                            type="number"
                            min="0"
                            value={pStock}
                            onChange={(e) => setPStock(e.target.value)}
                            className="w-full border border-zinc-300 px-3 py-2 font-mono text-xs"
                          />
                        </div>
                      )}
                      <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-700">Low-Stock Threshold</label>
                        <input
                          type="number"
                          min="0"
                          value={pThreshold}
                          onChange={(e) => setPThreshold(e.target.value)}
                          className="w-full border border-zinc-300 px-3 py-2 font-mono text-xs"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-700">Category</label>
                        <select
                          value={pCatId}
                          onChange={(e) => setPCatId(e.target.value)}
                          className="w-full border border-zinc-300 bg-white px-3 py-2 text-xs"
                        >
                          <option value="">None</option>
                          {categories.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-700">Product Design</label>
                        <select
                          value={pDesignId}
                          onChange={(e) => setPDesignId(e.target.value)}
                          className="w-full border border-zinc-300 bg-white px-3 py-2 text-xs"
                        >
                          <option value="">None</option>
                          {designs.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-700">
                        Variants (comma-separated, e.g. Standard, Gift Wrapped)
                      </label>
                      <input
                        value={pVariants}
                        onChange={(e) => setPVariants(e.target.value)}
                        className="w-full border border-zinc-300 px-3 py-2 text-xs"
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-700">Availability Mode</label>
                        <select
                          value={pAvailabilityType}
                          onChange={(e) => setPAvailabilityType(e.target.value as AvailabilityType)}
                          className="w-full border border-zinc-300 bg-white px-3 py-2 text-xs"
                        >
                          <option value="ready_made">Ready-Made (In Stock)</option>
                          <option value="made_to_order">Made to Order</option>
                          <option value="customizable">Customizable Handcraft</option>
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-700">Preparation &amp; Dispatch Lead Time</label>
                        <input
                          value={pPrepTime}
                          onChange={(e) => setPPrepTime(e.target.value)}
                          placeholder="e.g. Made to order · 5–7 business days"
                          className="w-full border border-zinc-300 px-3 py-2 text-xs"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-700">Yarn &amp; Materials</label>
                        <input
                          value={pMaterials}
                          onChange={(e) => setPMaterials(e.target.value)}
                          placeholder="e.g. 100% Mercerized Cotton Yarn"
                          className="w-full border border-zinc-300 px-3 py-2 text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-700">Dimensions / Measurements</label>
                        <input
                          value={pDimensions}
                          onChange={(e) => setPDimensions(e.target.value)}
                          placeholder="e.g. 38 cm × 34 cm · 28 cm drop"
                          className="w-full border border-zinc-300 px-3 py-2 text-xs"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-700">Colors (comma-separated)</label>
                        <input
                          value={pColors}
                          onChange={(e) => setPColors(e.target.value)}
                          placeholder="Sage & Cream, Ivory, Terracotta"
                          className="w-full border border-zinc-300 px-3 py-2 text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-700">Sizes (comma-separated)</label>
                        <input
                          value={pSizes}
                          onChange={(e) => setPSizes(e.target.value)}
                          placeholder="One Size, Medium, Throw (130×170 cm)"
                          className="w-full border border-zinc-300 px-3 py-2 text-xs"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-700">Care Instructions</label>
                      <input
                        value={pCare}
                        onChange={(e) => setPCare(e.target.value)}
                        placeholder="Gentle hand wash cold; reshape and dry flat."
                        className="w-full border border-zinc-300 px-3 py-2 text-xs"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-700">Primary Image URL or Upload</label>
                      <div className="flex gap-2">
                        <input
                          value={pImageUrl}
                          onChange={(e) => setPImageUrl(e.target.value)}
                          className="flex-1 border border-zinc-300 px-3 py-2 font-mono text-xs"
                        />
                        <label className="inline-flex cursor-pointer items-center gap-1.5 border border-zinc-300 bg-zinc-50 px-3 py-2 text-xs font-medium">
                          <Upload className="h-3.5 w-3.5" />
                          <span>Upload</span>
                          <input type="file" accept=".jpg,.jpeg,.png,.webp" onChange={handleProductImageUpload} className="hidden" />
                        </label>
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-700">
                        Gallery Image URLs (comma-separated)
                      </label>
                      <input
                        value={pGallery}
                        onChange={(e) => setPGallery(e.target.value)}
                        placeholder="/src/assets/images/...jpg, /uploads/..."
                        className="w-full border border-zinc-300 px-3 py-2 font-mono text-xs"
                      />
                    </div>

                    <div className="flex flex-wrap gap-4 pt-1 text-xs">
                      <label className="flex items-center gap-2">
                        <input type="checkbox" checked={pPublished} onChange={(e) => setPPublished(e.target.checked)} />
                        Published on Storefront
                      </label>
                      <label className="flex items-center gap-2">
                        <input type="checkbox" checked={pAvailable} onChange={(e) => setPAvailable(e.target.checked)} />
                        Available for Order
                      </label>
                      <label className="flex items-center gap-2">
                        <input type="checkbox" checked={pFeatured} onChange={(e) => setPFeatured(e.target.checked)} />
                        Featured
                      </label>
                    </div>

                    <div className="flex justify-end gap-2 pt-3">
                      <button
                        type="button"
                        onClick={() => setProdFormOpen(false)}
                        className="border border-zinc-300 px-4 py-2 text-xs font-medium"
                      >
                        Cancel
                      </button>
                      <button type="submit" className="bg-zinc-900 px-5 py-2 text-xs font-medium text-white">
                        {editingProduct ? 'Save Changes' : 'Create Product'}
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {deleteProdConfirm && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/40 p-4" role="dialog" aria-modal="true">
                  <div className="w-full max-w-md border border-zinc-200 bg-white p-6 shadow-xl">
                    <h3 className="text-base font-semibold text-zinc-900">Confirm Permanent Product Deletion</h3>
                    <p className="mt-2 text-xs text-zinc-600">
                      Remove <strong>{deleteProdConfirm.name}</strong> from the active catalogue? Existing historical orders and financial records remain preserved.
                    </p>
                    <div className="mt-5 flex justify-end gap-3">
                      <button
                        type="button"
                        onClick={() => setDeleteProdConfirm(null)}
                        className="border border-zinc-300 px-4 py-2 text-xs font-medium"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiRequest(`/api/admin/products/${deleteProdConfirm.id}`, { method: 'DELETE', auth: 'admin' });
                          setDeleteProdConfirm(null);
                          onStoreChanged();
                          await loadAllAdminData();
                        }}
                        className="bg-red-600 px-4 py-2 text-xs font-medium text-white"
                      >
                        Delete Product
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {section === 'categories' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await apiRequest('/api/admin/categories', {
                    method: 'POST',
                    auth: 'admin',
                    body: { name: catName, description: catDesc },
                  });
                  setCatName('');
                  setCatDesc('');
                  onStoreChanged();
                  await loadAllAdminData();
                }}
                className="space-y-3 border border-zinc-200 bg-white p-5 lg:col-span-4"
              >
                <h2 className="text-sm font-semibold text-zinc-900">Create Category</h2>
                <input
                  required
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  placeholder="Category Name"
                  className="w-full border border-zinc-300 px-3 py-2 text-xs"
                />
                <textarea
                  rows={2}
                  value={catDesc}
                  onChange={(e) => setCatDesc(e.target.value)}
                  placeholder="Description"
                  className="w-full border border-zinc-300 px-3 py-2 text-xs"
                />
                <button type="submit" className="w-full bg-zinc-900 px-4 py-2 text-xs font-medium text-white">
                  Add Category
                </button>
              </form>
              <div className="border border-zinc-200 bg-white lg:col-span-8">
                <div className="divide-y divide-zinc-100">
                  {categories.map((c) => (
                    <div key={c.id} className="flex items-center justify-between p-4 text-xs">
                      <div>
                        <div className="font-semibold text-zinc-900">{c.name}</div>
                        <div className="text-zinc-500">
                          {c.description} · {c.product_count ?? 0} product(s)
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiRequest(`/api/admin/categories/${c.id}`, { method: 'DELETE', auth: 'admin' });
                          onStoreChanged();
                          await loadAllAdminData();
                        }}
                        className="text-red-600 hover:underline"
                      >
                        Delete
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {section === 'designs' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await apiRequest('/api/admin/designs', {
                    method: 'POST',
                    auth: 'admin',
                    body: { name: dsnName, code: dsnCode, description: dsnDesc },
                  });
                  setDsnName('');
                  setDsnCode('');
                  setDsnDesc('');
                  await loadAllAdminData();
                }}
                className="space-y-3 border border-zinc-200 bg-white p-5 lg:col-span-4"
              >
                <h2 className="text-sm font-semibold text-zinc-900">Add Product Design</h2>
                <input
                  required
                  value={dsnName}
                  onChange={(e) => setDsnName(e.target.value)}
                  placeholder="Design Title"
                  className="w-full border border-zinc-300 px-3 py-2 text-xs"
                />
                <input
                  value={dsnCode}
                  onChange={(e) => setDsnCode(e.target.value)}
                  placeholder="Design Code (e.g. DSN-04)"
                  className="w-full border border-zinc-300 px-3 py-2 font-mono text-xs"
                />
                <textarea
                  rows={2}
                  value={dsnDesc}
                  onChange={(e) => setDsnDesc(e.target.value)}
                  placeholder="Material & design notes"
                  className="w-full border border-zinc-300 px-3 py-2 text-xs"
                />
                <button type="submit" className="w-full bg-zinc-900 px-4 py-2 text-xs font-medium text-white">
                  Save Design
                </button>
              </form>
              <div className="border border-zinc-200 bg-white lg:col-span-8">
                <div className="divide-y divide-zinc-100">
                  {designs.map((d) => (
                    <div key={d.id} className="flex items-center justify-between p-4 text-xs">
                      <div>
                        <div className="font-semibold text-zinc-900">
                          {d.name} <span className="font-mono text-zinc-500">({d.code})</span>
                        </div>
                        <div className="text-zinc-500">{d.description}</div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiRequest(`/api/admin/designs/${d.id}`, { method: 'DELETE', auth: 'admin' });
                          await loadAllAdminData();
                        }}
                        className="text-red-600 hover:underline"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {section === 'customers' && (
            <div className="space-y-4">
              <h2 className="text-lg font-semibold text-zinc-900">Customers ({customers.length})</h2>
              <div className="overflow-x-auto border border-zinc-200 bg-white">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-600">
                    <tr>
                      <th className="px-3 py-2.5 font-semibold">Name</th>
                      <th className="px-3 py-2.5 font-semibold">Phone</th>
                      <th className="px-3 py-2.5 font-semibold">Email</th>
                      <th className="px-3 py-2.5 font-semibold">City</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Orders</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Total Spent</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Tickets</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {customers.map((c) => (
                      <tr key={String(c.customer_key)}>
                        <td className="px-3 py-2.5 font-medium text-zinc-900">{String(c.customer_name)}</td>
                        <td className="px-3 py-2.5 font-mono text-zinc-600">{String(c.phone)}</td>
                        <td className="px-3 py-2.5 text-zinc-600">{String(c.email || '-')}</td>
                        <td className="px-3 py-2.5 text-zinc-600">{String(c.city)}</td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">{String(c.total_orders)}</td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-900">
                          {formatCurrency(Number(c.total_spent_cents))}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">{String(c.complaint_count)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {section === 'active_orders' && renderOrderTable(activeOrders, false)}
          {section === 'archived_orders' && renderOrderTable(archivedOrders, true)}

          {section === 'payments' && (
            <div className="space-y-4">
              <h2 className="text-lg font-semibold text-zinc-900">Payments &amp; Reconciliation ({payments.length})</h2>
              <div className="overflow-x-auto border border-zinc-200 bg-white">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-600">
                    <tr>
                      <th className="px-3 py-2.5 font-semibold">Payment Ref</th>
                      <th className="px-3 py-2.5 font-semibold">Order Ref</th>
                      <th className="px-3 py-2.5 font-semibold">Customer</th>
                      <th className="px-3 py-2.5 font-semibold">Method</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Amount</th>
                      <th className="px-3 py-2.5 font-semibold">Status</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {payments.map((p) => (
                      <tr key={p.id}>
                        <td className="px-3 py-2.5 font-mono text-zinc-900">{p.payment_ref}</td>
                        <td className="px-3 py-2.5 font-mono text-zinc-700">{p.order_ref}</td>
                        <td className="px-3 py-2.5 text-zinc-700">{p.customer_name}</td>
                        <td className="px-3 py-2.5 uppercase">{p.method}</td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">{formatCurrency(p.amount_cents)}</td>
                        <td className="px-3 py-2.5 uppercase font-medium">
                          {p.status} · {p.reconciliation_status}
                        </td>
                        <td className="px-3 py-2.5 text-right space-x-2">
                          {p.status === 'pending' && p.method === 'cod' && (
                            <button
                              type="button"
                              onClick={async () => {
                                await apiRequest(`/api/admin/payments/${p.id}/verify-cod`, {
                                  method: 'POST',
                                  auth: 'admin',
                                  body: {},
                                });
                                await loadAllAdminData();
                              }}
                              className="bg-zinc-900 px-2.5 py-1 text-white"
                            >
                              Verify COD Paid
                            </button>
                          )}
                          {p.status === 'paid' && (
                            <button
                              type="button"
                              onClick={async () => {
                                await apiRequest(`/api/admin/payments/${p.id}/refund`, {
                                  method: 'POST',
                                  auth: 'admin',
                                  body: { reason: 'Refunded by AMINA MALIK' },
                                });
                                await loadAllAdminData();
                              }}
                              className="border border-red-200 px-2.5 py-1 text-red-700"
                            >
                              Record Refund
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {section === 'inventory' && (
            <div className="space-y-4">
              <h2 className="text-lg font-semibold text-zinc-900">Inventory &amp; Threshold Control</h2>
              <div className="overflow-x-auto border border-zinc-200 bg-white">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-600">
                    <tr>
                      <th className="px-3 py-2.5 font-semibold">Product</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Available</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Sold</th>
                      <th className="px-3 py-2.5 font-semibold">Alert Level</th>
                      <th className="px-3 py-2.5 font-semibold">Min Threshold</th>
                      <th className="px-3 py-2.5 font-semibold">Restock / Adjust</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {inventory.map((item) => {
                      const pid = Number(item.id);
                      const level = String(item.alert_level);
                      return (
                        <tr key={pid}>
                          <td className="px-3 py-2.5">
                            <div className="font-medium text-zinc-900">{String(item.name)}</div>
                            <div className="font-mono text-zinc-500">{String(item.sku)}</div>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums">
                            {String(item.stock_qty)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">{String(item.sold_qty)}</td>
                          <td className="px-3 py-2.5 uppercase font-medium">
                            <span
                              className={
                                level === 'out_of_stock' || level === 'critical'
                                  ? 'text-red-700'
                                  : level === 'low_stock'
                                    ? 'text-amber-700'
                                    : 'text-emerald-700'
                              }
                            >
                              {level.replace('_', ' ')}
                            </span>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                min="0"
                                value={thresholdMap[pid] ?? String(item.low_stock_threshold)}
                                onChange={(e) => setThresholdMap((p) => ({ ...p, [pid]: e.target.value }))}
                                className="w-16 border border-zinc-300 px-2 py-1 font-mono text-xs"
                              />
                              <button
                                type="button"
                                onClick={async () => {
                                  await apiRequest(`/api/admin/inventory/${pid}/threshold`, {
                                    method: 'PATCH',
                                    auth: 'admin',
                                    body: { lowStockThreshold: Number(thresholdMap[pid] ?? item.low_stock_threshold) },
                                  });
                                  await loadAllAdminData();
                                }}
                                className="border border-zinc-300 px-2 py-1 text-zinc-700 hover:bg-zinc-100"
                              >
                                Save
                              </button>
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                placeholder="+10 / -2"
                                value={stockDeltaMap[pid] ?? ''}
                                onChange={(e) => setStockDeltaMap((p) => ({ ...p, [pid]: e.target.value }))}
                                className="w-20 border border-zinc-300 px-2 py-1 font-mono text-xs"
                              />
                              <button
                                type="button"
                                onClick={async () => {
                                  const delta = Number(stockDeltaMap[pid] ?? 0);
                                  if (!delta) return;
                                  await apiRequest(`/api/admin/inventory/${pid}/adjust`, {
                                    method: 'POST',
                                    auth: 'admin',
                                    body: {
                                      movementType: delta > 0 ? 'restock' : 'adjustment',
                                      qtyDelta: delta,
                                    },
                                  });
                                  setStockDeltaMap((p) => ({ ...p, [pid]: '' }));
                                  onStoreChanged();
                                  await loadAllAdminData();
                                }}
                                className="bg-zinc-900 px-2.5 py-1 text-white"
                              >
                                Apply
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {section === 'alerts' && (
            <div className="space-y-4">
              <h2 className="text-lg font-semibold text-zinc-900">Automatic Low-Inventory Alerts ({alerts.length})</h2>
              <div className="divide-y divide-zinc-200 border border-zinc-200 bg-white">
                {alerts.map((a) => (
                  <div key={String(a.id)} className="flex flex-wrap items-center justify-between gap-3 p-4 text-xs">
                    <div>
                      <div className="font-semibold text-zinc-900">
                        <span className="uppercase text-amber-700">{String(a.level).replace('_', ' ')}</span> ·{' '}
                        {String(a.product_name)} ({String(a.product_sku)})
                      </div>
                      <div className="mt-1 text-zinc-600">
                        Remaining Stock: <strong className="font-mono">{String(a.remaining_qty)}</strong> · Configured Threshold:{' '}
                        <strong className="font-mono">{String(a.threshold_qty)}</strong> ·{' '}
                        {new Date(String(a.created_at)).toLocaleString()}
                      </div>
                    </div>
                    {a.acknowledged ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700">
                        <Check className="h-3.5 w-3.5" />
                        Acknowledged by {String(a.acknowledged_by)}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiRequest(`/api/admin/alerts/${a.id}/acknowledge`, { method: 'POST', auth: 'admin' });
                          await loadAllAdminData();
                        }}
                        className="bg-zinc-900 px-3 py-1.5 text-white"
                      >
                        Acknowledge Alert
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {[
            'complaints',
            'tickets',
            'customer_records',
            'reports',
            'analytics',
            'notifications',
            'files',
            'cache',
            'security',
            'health',
            'config',
          ].includes(section) && (
            <AdminOpsPanels
              section={section}
              tickets={tickets}
              customerRecords={customerRecords}
              reportData={reportData}
              analytics={analytics}
              notifications={notifications}
              files={files}
              cacheInfo={cacheInfo}
              auditData={auditData}
              health={health}
              config={config}
              onRefresh={loadAllAdminData}
              onLoadReports={async (category, period, from, to, search) => {
                const q = new URLSearchParams({ category, period, from, to, search });
                const rep = await apiRequest<typeof reportData>(`/api/admin/reports?${q.toString()}`, { auth: 'admin' });
                setReportData(rep);
              }}
              onSearchRecords={async (search) => {
                const res = await apiRequest<{ records: Array<Record<string, unknown>> }>(
                  `/api/admin/customer-records?search=${encodeURIComponent(search)}`,
                  { auth: 'admin' }
                );
                setCustomerRecords(res.records);
              }}
              onStoreChanged={onStoreChanged}
            />
          )}
        </main>
      </div>
    </div>
  );
};
