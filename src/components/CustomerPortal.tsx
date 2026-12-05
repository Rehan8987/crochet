import React, { useEffect, useState } from 'react';
import { Download, LogOut, Search, Upload } from 'lucide-react';
import { apiRequest, formatCurrency, setCustomerToken, triggerCsvDownload } from '../api';
import { CustomerUser, Order, OrderItem, Ticket } from '../types';

interface Props {
  initialTab: 'track' | 'support' | 'account';
  customerUser: CustomerUser | null;
  onCustomerAuth: (user: CustomerUser | null) => void;
}

export const CustomerPortal: React.FC<Props> = ({ initialTab, customerUser, onCustomerAuth }) => {
  const [tab, setTab] = useState<'track' | 'support' | 'account'>(initialTab);

  // Order lookup
  const [lookupRef, setLookupRef] = useState('');
  const [lookupContact, setLookupContact] = useState('');
  const [lookupOrder, setLookupOrder] = useState<{ order: Order; items: OrderItem[] } | null>(null);
  const [lookupError, setLookupError] = useState('');

  // Support / Complaint form
  const [ticketType, setTicketType] = useState<'support' | 'complaint'>('support');
  const [tName, setTName] = useState('');
  const [tPhone, setTPhone] = useState('');
  const [tEmail, setTEmail] = useState('');
  const [tOrderRef, setTOrderRef] = useState('');
  const [tCategory, setTCategory] = useState('Order & Fulfillment');
  const [tPriority, setTPriority] = useState<'low' | 'medium' | 'high' | 'urgent'>('medium');
  const [tSubject, setTSubject] = useState('');
  const [tDescription, setTDescription] = useState('');
  const [tAttachmentUrl, setTAttachmentUrl] = useState('');
  const [tAttachmentName, setTAttachmentName] = useState('');
  const [tCreated, setTCreated] = useState<Ticket | null>(null);
  const [tError, setTError] = useState('');

  // Ticket lookup
  const [tLookupRef, setTLookupRef] = useState('');
  const [tLookupContact, setTLookupContact] = useState('');
  const [foundTicket, setFoundTicket] = useState<Ticket | null>(null);

  // Customer Auth & Own History
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [authName, setAuthName] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPhone, setAuthPhone] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authAddress, setAuthAddress] = useState('');
  const [authCity, setAuthCity] = useState('');
  const [authError, setAuthError] = useState('');
  const [myOrders, setMyOrders] = useState<Order[]>([]);
  const [myTickets, setMyTickets] = useState<Ticket[]>([]);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (customerUser) {
      setTName((p) => p || customerUser.name);
      setTPhone((p) => p || customerUser.phone);
      setTEmail((p) => p || customerUser.email);
      void loadCustomerRecords();
    } else {
      setMyOrders([]);
      setMyTickets([]);
    }
  }, [customerUser]);

  async function loadCustomerRecords() {
    try {
      const [ordRes, tktRes] = await Promise.all([
        apiRequest<{ orders: Order[] }>('/api/customer/orders', { auth: 'customer' }),
        apiRequest<{ tickets: Ticket[] }>('/api/tickets/mine', { auth: 'customer' }),
      ]);
      setMyOrders(ordRes.orders);
      setMyTickets(tktRes.tickets);
    } catch {
      // ignore if session expired
    }
  }

  async function handleOrderLookup(e: React.FormEvent) {
    e.preventDefault();
    setLookupError('');
    setLookupOrder(null);
    try {
      const res = await apiRequest<{ order: Order; items: OrderItem[] }>('/api/orders/lookup', {
        method: 'POST',
        body: { orderRef: lookupRef, contact: lookupContact },
      });
      setLookupOrder(res);
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : 'Order lookup failed.');
    }
  }

  async function handleAttachmentUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setTError('');
    const formData = new FormData();
    formData.append('category', 'complaint_attachment');
    formData.append('file', file);
    try {
      const res = await apiRequest<{ file: { url: string; originalName: string } }>('/api/uploads', {
        method: 'POST',
        body: formData,
        isFormData: true,
      });
      setTAttachmentUrl(res.file.url);
      setTAttachmentName(res.file.originalName);
    } catch (err) {
      setTError(err instanceof Error ? err.message : 'Attachment upload failed.');
    }
  }

  async function handleTicketSubmit(e: React.FormEvent) {
    e.preventDefault();
    setTError('');
    setTCreated(null);
    try {
      const res = await apiRequest<{ ticket: Ticket }>('/api/tickets', {
        method: 'POST',
        auth: customerUser ? 'customer' : 'none',
        body: {
          type: ticketType,
          customerName: tName,
          customerPhone: tPhone,
          customerEmail: tEmail,
          orderRef: tOrderRef,
          category: tCategory,
          priority: tPriority,
          subject: tSubject,
          description: tDescription,
          attachmentUrl: tAttachmentUrl,
        },
      });
      setTCreated(res.ticket);
      setTSubject('');
      setTDescription('');
      setTAttachmentUrl('');
      setTAttachmentName('');
      if (customerUser) void loadCustomerRecords();
    } catch (err) {
      setTError(err instanceof Error ? err.message : 'Unable to submit ticket.');
    }
  }

  async function handleTicketLookup(e: React.FormEvent) {
    e.preventDefault();
    setFoundTicket(null);
    try {
      const res = await apiRequest<{ ticket: Ticket; messages: Ticket['messages'] }>('/api/tickets/lookup', {
        method: 'POST',
        body: { ticketRef: tLookupRef, contact: tLookupContact },
      });
      setFoundTicket({ ...res.ticket, messages: res.messages });
    } catch (err) {
      setTError(err instanceof Error ? err.message : 'Ticket not found.');
    }
  }

  async function handleCustomerAuth(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    try {
      const endpoint = authMode === 'login' ? '/api/auth/customer/login' : '/api/auth/customer/register';
      const body =
        authMode === 'login'
          ? { email: authEmail, password: authPassword }
          : {
              name: authName,
              email: authEmail,
              phone: authPhone,
              password: authPassword,
              defaultAddress: authAddress,
              defaultCity: authCity,
            };
      const res = await apiRequest<{ token: string; user: CustomerUser }>(endpoint, { method: 'POST', body });
      setCustomerToken(res.token);
      onCustomerAuth(res.user);
      setAuthPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    }
  }

  async function handleDownloadOwnRecords() {
    const csv = await apiRequest<string>('/api/customer/records/export', { auth: 'customer' });
    triggerCsvDownload(csv, 'my-maison-apex-orders.csv');
  }

  return (
    <section className="mx-auto max-w-6xl px-6 py-10">
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 pb-4">
        <div>
          <h2 className="font-display text-2xl font-semibold text-zinc-900">Customer Care &amp; Account</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Track orders, manage your personal purchase history, or open a support ticket.
          </p>
        </div>

        <div className="flex items-center gap-1 bg-zinc-100 p-1">
          <button
            type="button"
            onClick={() => setTab('track')}
            className={`px-3.5 py-2 text-xs font-medium whitespace-nowrap ${
              tab === 'track' ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            Track Order
          </button>
          <button
            type="button"
            onClick={() => setTab('support')}
            className={`px-3.5 py-2 text-xs font-medium whitespace-nowrap ${
              tab === 'support' ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            Support &amp; Complaints
          </button>
          <button
            type="button"
            onClick={() => setTab('account')}
            className={`px-3.5 py-2 text-xs font-medium whitespace-nowrap ${
              tab === 'account' ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            {customerUser ? `Account (${customerUser.name.split(' ')[0]})` : 'Customer Sign In'}
          </button>
        </div>
      </div>

      {tab === 'track' && (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          <form onSubmit={handleOrderLookup} className="space-y-4 border border-zinc-200 bg-white p-6 lg:col-span-5">
            <h3 className="text-base font-semibold text-zinc-900">Order Receipt Lookup</h3>
            <p className="text-xs text-zinc-500">
              Enter your consolidated order reference and the phone number or email used at checkout.
            </p>
            <div>
              <label htmlFor="lookup-ref" className="mb-1 block text-xs font-medium text-zinc-700">
                Order Reference
              </label>
              <input
                id="lookup-ref"
                required
                value={lookupRef}
                onChange={(e) => setLookupRef(e.target.value)}
                placeholder="ORD-261204-XXXXXX"
                className="w-full border border-zinc-300 px-3 py-2 font-mono text-sm focus:border-zinc-900 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="lookup-contact" className="mb-1 block text-xs font-medium text-zinc-700">
                Phone Number or Email
              </label>
              <input
                id="lookup-contact"
                required
                value={lookupContact}
                onChange={(e) => setLookupContact(e.target.value)}
                placeholder="+1 415 555 0142"
                className="w-full border border-zinc-300 px-3 py-2 text-sm focus:border-zinc-900 focus:outline-none"
              />
            </div>
            {lookupError && (
              <p className="border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
                {lookupError}
              </p>
            )}
            <button
              type="submit"
              className="inline-flex w-full items-center justify-center gap-2 bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-zinc-800"
            >
              <Search className="h-4 w-4" />
              <span>Find Order</span>
            </button>
          </form>

          <div className="border border-zinc-200 bg-zinc-50/50 p-6 lg:col-span-7">
            {lookupOrder ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3">
                  <div>
                    <div className="font-mono text-base font-semibold text-zinc-900">{lookupOrder.order.order_ref}</div>
                    <div className="text-xs text-zinc-500">
                      Placed {new Date(lookupOrder.order.created_at).toLocaleString()}
                    </div>
                  </div>
                  <div className="text-right text-xs">
                    <div className="font-semibold uppercase text-zinc-900">Order: {lookupOrder.order.order_status}</div>
                    <div className="text-zinc-600">Payment: {lookupOrder.order.payment_status.toUpperCase()}</div>
                  </div>
                </div>
                <div className="divide-y divide-zinc-200 bg-white border border-zinc-200">
                  {lookupOrder.items.map((item) => (
                    <div key={item.id} className="flex justify-between px-4 py-3 text-sm">
                      <div>
                        <div className="font-medium text-zinc-900">{item.product_name}</div>
                        <div className="text-xs text-zinc-500">
                          {item.variant_label} · Qty {item.quantity}
                        </div>
                      </div>
                      <span className="font-mono tabular-nums">{formatCurrency(item.line_total_cents)}</span>
                    </div>
                  ))}
                </div>
                <div className="flex justify-between text-sm font-semibold text-zinc-900">
                  <span>Consolidated Total</span>
                  <span className="font-mono tabular-nums">{formatCurrency(lookupOrder.order.total_cents)}</span>
                </div>
              </div>
            ) : (
              <div className="flex h-full min-h-[180px] items-center justify-center text-xs text-zinc-500">
                Enter an order reference on the left to inspect itemized delivery and payment status.
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'support' && (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          <form onSubmit={handleTicketSubmit} className="space-y-4 border border-zinc-200 bg-white p-6 lg:col-span-7">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-zinc-900">Open Support Inquiry or Complaint</h3>
              <div className="flex border border-zinc-200">
                <button
                  type="button"
                  onClick={() => setTicketType('support')}
                  className={`px-3 py-1 text-xs font-medium ${
                    ticketType === 'support' ? 'bg-zinc-900 text-white' : 'bg-white text-zinc-600'
                  }`}
                >
                  Support
                </button>
                <button
                  type="button"
                  onClick={() => setTicketType('complaint')}
                  className={`px-3 py-1 text-xs font-medium ${
                    ticketType === 'complaint' ? 'bg-zinc-900 text-white' : 'bg-white text-zinc-600'
                  }`}
                >
                  Complaint
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="tkt-name" className="mb-1 block text-xs font-medium text-zinc-700">
                  Your Name *
                </label>
                <input
                  id="tkt-name"
                  required
                  value={tName}
                  onChange={(e) => setTName(e.target.value)}
                  className="w-full border border-zinc-300 px-3 py-2 text-sm focus:border-zinc-900 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="tkt-phone" className="mb-1 block text-xs font-medium text-zinc-700">
                  Phone Number *
                </label>
                <input
                  id="tkt-phone"
                  required
                  value={tPhone}
                  onChange={(e) => setTPhone(e.target.value)}
                  className="w-full border border-zinc-300 px-3 py-2 text-sm focus:border-zinc-900 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="tkt-email" className="mb-1 block text-xs font-medium text-zinc-700">
                  Email Address
                </label>
                <input
                  id="tkt-email"
                  type="email"
                  value={tEmail}
                  onChange={(e) => setTEmail(e.target.value)}
                  className="w-full border border-zinc-300 px-3 py-2 text-sm focus:border-zinc-900 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="tkt-order" className="mb-1 block text-xs font-medium text-zinc-700">
                  Order Reference (optional)
                </label>
                <input
                  id="tkt-order"
                  value={tOrderRef}
                  onChange={(e) => setTOrderRef(e.target.value)}
                  placeholder="ORD-..."
                  className="w-full border border-zinc-300 px-3 py-2 font-mono text-sm focus:border-zinc-900 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="tkt-cat" className="mb-1 block text-xs font-medium text-zinc-700">
                  Category
                </label>
                <select
                  id="tkt-cat"
                  value={tCategory}
                  onChange={(e) => setTCategory(e.target.value)}
                  className="w-full border border-zinc-300 bg-white px-3 py-2 text-sm focus:border-zinc-900 focus:outline-none"
                >
                  <option>Order &amp; Fulfillment</option>
                  <option>Product Quality / Damage</option>
                  <option>Payment &amp; Billing</option>
                  <option>Shipping &amp; Delivery</option>
                  <option>General Inquiry</option>
                </select>
              </div>
              <div>
                <label htmlFor="tkt-priority" className="mb-1 block text-xs font-medium text-zinc-700">
                  Priority
                </label>
                <select
                  id="tkt-priority"
                  value={tPriority}
                  onChange={(e) => setTPriority(e.target.value as 'low' | 'medium' | 'high' | 'urgent')}
                  className="w-full border border-zinc-300 bg-white px-3 py-2 text-sm focus:border-zinc-900 focus:outline-none"
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="urgent">Urgent</option>
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="tkt-subj" className="mb-1 block text-xs font-medium text-zinc-700">
                Subject *
              </label>
              <input
                id="tkt-subj"
                required
                value={tSubject}
                onChange={(e) => setTSubject(e.target.value)}
                placeholder="Brief summary of your inquiry or issue"
                className="w-full border border-zinc-300 px-3 py-2 text-sm focus:border-zinc-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="tkt-desc" className="mb-1 block text-xs font-medium text-zinc-700">
                Details *
              </label>
              <textarea
                id="tkt-desc"
                required
                rows={4}
                value={tDescription}
                onChange={(e) => setTDescription(e.target.value)}
                placeholder="Describe how our team can help..."
                className="w-full border border-zinc-300 px-3 py-2 text-sm focus:border-zinc-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">
                Supporting Attachment (optional JPG, PNG, PDF up to 5 MB)
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2 border border-zinc-300 bg-zinc-50 px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-100">
                <Upload className="h-3.5 w-3.5" />
                <span>{tAttachmentName || 'Choose File'}</span>
                <input type="file" accept=".jpg,.jpeg,.png,.webp,.pdf,.txt" onChange={handleAttachmentUpload} className="hidden" />
              </label>
            </div>

            {tError && (
              <p className="border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
                {tError}
              </p>
            )}
            {tCreated && (
              <div className="border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                Ticket submitted successfully. Your tracking reference is{' '}
                <strong className="font-mono">{tCreated.ticket_ref}</strong>.
              </div>
            )}

            <button
              type="submit"
              className="w-full bg-zinc-900 px-5 py-3 text-sm font-medium text-white hover:bg-zinc-800"
            >
              Submit {ticketType === 'complaint' ? 'Complaint' : 'Support Ticket'}
            </button>
          </form>

          <div className="space-y-6 lg:col-span-5">
            <form onSubmit={handleTicketLookup} className="space-y-3 border border-zinc-200 bg-white p-6">
              <h3 className="text-base font-semibold text-zinc-900">Check Ticket Status</h3>
              <input
                required
                value={tLookupRef}
                onChange={(e) => setTLookupRef(e.target.value)}
                placeholder="Ticket Ref (TKT-...)"
                className="w-full border border-zinc-300 px-3 py-2 font-mono text-sm focus:border-zinc-900 focus:outline-none"
              />
              <input
                required
                value={tLookupContact}
                onChange={(e) => setTLookupContact(e.target.value)}
                placeholder="Phone or Email"
                className="w-full border border-zinc-300 px-3 py-2 text-sm focus:border-zinc-900 focus:outline-none"
              />
              <button
                type="submit"
                className="w-full border border-zinc-900 bg-white px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-50"
              >
                Check Status
              </button>
            </form>

            {foundTicket && (
              <div className="space-y-3 border border-zinc-200 bg-zinc-50 p-5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold text-zinc-900">{foundTicket.ticket_ref}</span>
                  <span className="font-semibold uppercase text-zinc-700">{foundTicket.status}</span>
                </div>
                <div className="font-medium text-zinc-900">{foundTicket.subject}</div>
                <div className="space-y-2 border-t border-zinc-200 pt-2">
                  {(foundTicket.messages ?? []).map((m) => (
                    <div key={m.id} className="border border-zinc-200 bg-white p-2.5">
                      <div className="font-semibold text-zinc-800">{m.sender_name}</div>
                      <p className="mt-1 text-zinc-600">{m.message}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'account' && (
        <div>
          {!customerUser ? (
            <form onSubmit={handleCustomerAuth} className="mx-auto max-w-md space-y-4 border border-zinc-200 bg-white p-6">
              <div className="flex items-center justify-between border-b border-zinc-200 pb-3">
                <h3 className="text-base font-semibold text-zinc-900">
                  {authMode === 'login' ? 'Customer Sign In' : 'Create Customer Account'}
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode(authMode === 'login' ? 'register' : 'login');
                    setAuthError('');
                  }}
                  className="text-xs font-medium text-zinc-600 underline hover:text-zinc-900"
                >
                  {authMode === 'login' ? 'Need an account?' : 'Already registered?'}
                </button>
              </div>

              {authMode === 'register' && (
                <>
                  <input
                    required
                    value={authName}
                    onChange={(e) => setAuthName(e.target.value)}
                    placeholder="Full Name"
                    className="w-full border border-zinc-300 px-3 py-2 text-sm"
                  />
                  <input
                    required
                    value={authPhone}
                    onChange={(e) => setAuthPhone(e.target.value)}
                    placeholder="Phone Number"
                    className="w-full border border-zinc-300 px-3 py-2 text-sm"
                  />
                  <input
                    value={authAddress}
                    onChange={(e) => setAuthAddress(e.target.value)}
                    placeholder="Default Delivery Address"
                    className="w-full border border-zinc-300 px-3 py-2 text-sm"
                  />
                  <input
                    value={authCity}
                    onChange={(e) => setAuthCity(e.target.value)}
                    placeholder="City"
                    className="w-full border border-zinc-300 px-3 py-2 text-sm"
                  />
                </>
              )}

              <input
                required
                type="email"
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                placeholder="Email Address"
                className="w-full border border-zinc-300 px-3 py-2 text-sm"
              />
              <input
                required
                type="password"
                minLength={8}
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                placeholder="Password (min 8 characters)"
                className="w-full border border-zinc-300 px-3 py-2 text-sm"
              />

              {authError && (
                <p className="border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
                  {authError}
                </p>
              )}

              <button type="submit" className="w-full bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-zinc-800">
                {authMode === 'login' ? 'Sign In' : 'Create Customer Account'}
              </button>
            </form>
          ) : (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border border-zinc-200 bg-zinc-50 p-5">
                <div>
                  <h3 className="text-base font-semibold text-zinc-900">{customerUser.name}</h3>
                  <p className="text-xs text-zinc-600">
                    {customerUser.email} · {customerUser.phone} · Shopping Account
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={handleDownloadOwnRecords}
                    className="inline-flex items-center gap-2 border border-zinc-300 bg-white px-3.5 py-2 text-xs font-medium text-zinc-800 hover:bg-zinc-100"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download My Orders (CSV)</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiRequest('/api/auth/customer/logout', { method: 'POST', auth: 'customer' });
                      setCustomerToken(null);
                      onCustomerAuth(null);
                    }}
                    className="inline-flex items-center gap-2 border border-zinc-300 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-100"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <div className="border border-zinc-200 p-5">
                  <h4 className="mb-3 text-sm font-semibold text-zinc-900">My Order History ({myOrders.length})</h4>
                  {myOrders.length === 0 ? (
                    <p className="text-xs text-zinc-500">No orders placed under this account yet.</p>
                  ) : (
                    <div className="divide-y divide-zinc-100">
                      {myOrders.map((o) => (
                        <div key={o.id} className="py-3 text-xs">
                          <div className="flex justify-between font-medium text-zinc-900">
                            <span className="font-mono">{o.order_ref}</span>
                            <span className="font-mono tabular-nums">{formatCurrency(o.total_cents)}</span>
                          </div>
                          <div className="mt-1 text-zinc-500">
                            {new Date(o.created_at).toLocaleDateString()} · Order: {o.order_status} · Payment: {o.payment_status}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="border border-zinc-200 p-5">
                  <h4 className="mb-3 text-sm font-semibold text-zinc-900">My Support Tickets ({myTickets.length})</h4>
                  {myTickets.length === 0 ? (
                    <p className="text-xs text-zinc-500">No support tickets submitted under this account.</p>
                  ) : (
                    <div className="divide-y divide-zinc-100">
                      {myTickets.map((t) => (
                        <div key={t.id} className="py-3 text-xs">
                          <div className="flex justify-between font-medium text-zinc-900">
                            <span className="font-mono">{t.ticket_ref}</span>
                            <span className="uppercase">{t.status}</span>
                          </div>
                          <div className="mt-1 text-zinc-700">{t.subject}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
