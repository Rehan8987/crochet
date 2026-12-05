// Auth tokens are stored strictly in JS memory (never in localStorage/sessionStorage).
// Only an opaque non-auth anonymous cartSessionId is retained in sessionStorage to keep
// a shopper's cart intact without merging separate users on the same IP address.

let adminBearerToken: string | null = null;
let customerBearerToken: string | null = null;
let memoryCartId: string | null = null;

export function setAdminToken(token: string | null): void {
  adminBearerToken = token;
}

export function getAdminToken(): string | null {
  return adminBearerToken;
}

export function setCustomerToken(token: string | null): void {
  customerBearerToken = token;
}

export function getCustomerToken(): string | null {
  return customerBearerToken;
}

export function getCartSessionId(): string | null {
  if (memoryCartId) return memoryCartId;
  try {
    const val = window.sessionStorage.getItem('apex_cart_sid');
    if (val) {
      memoryCartId = val;
      return val;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function setCartSessionId(id: string): void {
  memoryCartId = id;
  try {
    window.sessionStorage.setItem('apex_cart_sid', id);
  } catch {
    // ignore storage errors
  }
}

export async function apiRequest<T = unknown>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    auth?: 'admin' | 'customer' | 'none';
    isFormData?: boolean;
  } = {}
): Promise<T> {
  const { method = 'GET', body, auth = 'none', isFormData = false } = options;
  const headers: Record<string, string> = {};

  const cartId = getCartSessionId();
  if (cartId) {
    headers['x-cart-session'] = cartId;
  }

  if (auth === 'admin' && adminBearerToken) {
    headers['Authorization'] = `Bearer ${adminBearerToken}`;
  } else if (auth === 'customer' && customerBearerToken) {
    headers['Authorization'] = `Bearer ${customerBearerToken}`;
  }

  if (body && !isFormData) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(path, {
    method,
    headers,
    body: body ? (isFormData ? (body as FormData) : JSON.stringify(body)) : undefined,
  });

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('text/csv')) {
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    return (await res.text()) as unknown as T;
  }
  if (contentType.includes('application/octet-stream')) {
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    return (await res.blob()) as unknown as T;
  }

  if (!contentType.includes('application/json')) {
    throw new Error(
      `API endpoint returned non-JSON response (HTTP ${res.status}). Ensure backend API routes are deployed and reachable.`
    );
  }

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = new Error(String(data.error || `Request failed with status ${res.status}`));
    (err as Error & { code?: string; status?: number }).code = data.code ? String(data.code) : undefined;
    (err as Error & { code?: string; status?: number }).status = res.status;
    throw err;
  }

  if (typeof data.cartId === 'string' && data.cartId) {
    setCartSessionId(data.cartId);
  }

  return data as T;
}

export function formatCurrency(cents: number): string {
  return `$${(Number(cents || 0) / 100).toFixed(2)}`;
}

export function parseStringList(rawJson?: string, fallback: string[] = []): string[] {
  if (!rawJson) return fallback;
  try {
    const parsed = JSON.parse(rawJson);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.map(String).filter(Boolean);
    }
  } catch {
    // ignore
  }
  return fallback;
}

export function parseVariants(variantsJson: string): string[] {
  return parseStringList(variantsJson, ['Standard']);
}

export function triggerCsvDownload(csvContent: string, filename: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  triggerBlobDownload(blob, filename);
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
