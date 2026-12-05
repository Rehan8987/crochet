import React, { useEffect, useState } from 'react';
import { CheckCircle2, Minus, Plus, Printer, ShoppingBag, Trash2, X } from 'lucide-react';
import { apiRequest, formatCurrency } from '../api';
import { CartState, CustomerUser, Order, OrderItem, Payment } from '../types';

interface Props {
  open: boolean;
  cart: CartState;
  gatewayConfigured: boolean;
  customerUser: CustomerUser | null;
  onClose: () => void;
  onUpdateQty: (itemId: number, quantity: number) => Promise<void>;
  onRemoveItem: (itemId: number) => Promise<void>;
  onCheckoutSuccess: (result: { order: Order; items: OrderItem[]; payment: Payment }) => void;
}

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `chk_${crypto.randomUUID()}`;
  }
  return `chk_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export const CartDrawer: React.FC<Props> = ({
  open,
  cart,
  gatewayConfigured,
  customerUser,
  onClose,
  onUpdateQty,
  onRemoveItem,
  onCheckoutSuccess,
}) => {
  const [step, setStep] = useState<'cart' | 'checkout' | 'confirmation'>('cart');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [city, setCity] = useState('');
  const [notes, setNotes] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'cod' | 'card'>('cod');
  const [idempotencyKey, setIdempotencyKey] = useState(makeIdempotencyKey);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [confirmedResult, setConfirmedResult] = useState<{
    order: Order;
    items: OrderItem[];
    payment: Payment;
  } | null>(null);

  useEffect(() => {
    if (customerUser) {
      setCustomerName((prev) => prev || customerUser.name);
      setCustomerPhone((prev) => prev || customerUser.phone);
      setCustomerEmail((prev) => prev || customerUser.email);
      setDeliveryAddress((prev) => prev || customerUser.defaultAddress || '');
      setCity((prev) => prev || customerUser.defaultCity || '');
    }
  }, [customerUser]);

  useEffect(() => {
    if (!open && step === 'confirmation') {
      setStep('cart');
      setConfirmedResult(null);
      setIdempotencyKey(makeIdempotencyKey());
    }
  }, [open, step]);

  if (!open) return null;

  async function handlePlaceOrder(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setError('');
    setSubmitting(true);
    try {
      const result = await apiRequest<{
        order: Order;
        items: OrderItem[];
        payment: Payment;
      }>('/api/checkout', {
        method: 'POST',
        auth: customerUser ? 'customer' : 'none',
        body: {
          customerName,
          customerPhone,
          customerEmail,
          deliveryAddress,
          city,
          notes,
          paymentMethod,
          idempotencyKey,
        },
      });
      setConfirmedResult(result);
      setStep('confirmation');
      setIdempotencyKey(makeIdempotencyKey());
      onCheckoutSuccess(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete checkout.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-zinc-900/40" role="dialog" aria-modal="true" aria-label="Shopping Bag">
      <div className="flex h-full w-full max-w-lg flex-col border-l border-zinc-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-200 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <ShoppingBag className="h-4 w-4 text-zinc-900" />
            <h2 className="text-base font-semibold text-zinc-900">
              {step === 'cart' && `Shopping Bag (${cart.itemCount})`}
              {step === 'checkout' && 'Consolidated Checkout'}
              {step === 'confirmation' && 'Order Confirmation'}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              if (step === 'confirmation') setStep('cart');
              onClose();
            }}
            aria-label="Close shopping bag"
            className="flex h-9 w-9 items-center justify-center border border-zinc-200 text-zinc-700 hover:bg-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5">
          {step === 'cart' && (
            <>
              {cart.items.length === 0 ? (
                <div className="flex h-64 flex-col items-center justify-center gap-3 text-center">
                  <ShoppingBag className="h-8 w-8 text-zinc-300" />
                  <p className="text-sm font-medium text-zinc-800">Your shopping bag is empty</p>
                  <p className="max-w-xs text-xs text-zinc-500">
                    Add multiple items to place a single consolidated order with one order reference.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-zinc-100">
                  {cart.items.map((item) => (
                    <div key={item.id} className="flex gap-4 py-4">
                      <img
                        src={item.image_url}
                        alt={item.name}
                        referrerPolicy="no-referrer"
                        className="h-20 w-20 shrink-0 border border-zinc-200 bg-zinc-50 object-cover"
                      />
                      <div className="flex flex-1 flex-col justify-between">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <h3 className="text-sm font-medium text-zinc-900">{item.name}</h3>
                            <p className="mt-0.5 text-xs text-zinc-500">
                              {item.variant_label} · <span className="font-mono">{item.sku}</span>
                            </p>
                          </div>
                          <span className="font-mono text-sm font-medium tabular-nums text-zinc-900">
                            {formatCurrency(item.price_cents * item.quantity)}
                          </span>
                        </div>

                        <div className="mt-3 flex items-center justify-between">
                          <div className="flex items-center border border-zinc-200">
                            <button
                              type="button"
                              aria-label={`Decrease quantity of ${item.name}`}
                              onClick={() => onUpdateQty(item.id, item.quantity - 1)}
                              className="flex h-8 w-8 items-center justify-center text-zinc-700 hover:bg-zinc-50"
                            >
                              <Minus className="h-3 w-3" />
                            </button>
                            <span className="w-8 text-center font-mono text-xs tabular-nums">{item.quantity}</span>
                            <button
                              type="button"
                              aria-label={`Increase quantity of ${item.name}`}
                              disabled={
                                item.availability_type !== 'made_to_order' &&
                                item.availability_type !== 'customizable' &&
                                item.quantity >= item.stock_qty
                              }
                              onClick={() => onUpdateQty(item.id, item.quantity + 1)}
                              className="flex h-8 w-8 items-center justify-center text-zinc-700 hover:bg-zinc-50 disabled:opacity-40"
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => onRemoveItem(item.id)}
                            aria-label={`Remove ${item.name} from bag`}
                            className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-red-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>Remove</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {step === 'checkout' && (
            <form id="consolidated-checkout-form" onSubmit={handlePlaceOrder} className="space-y-4">
              <div className="border border-zinc-200 bg-zinc-50 p-3 text-xs text-zinc-700">
                Consolidating <strong className="font-semibold">{cart.items.length} product line(s)</strong> ({cart.itemCount}{' '}
                total units) into <strong>one single order reference</strong>.
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="chk-name" className="mb-1 block text-xs font-medium text-zinc-700">
                    Full Name *
                  </label>
                  <input
                    id="chk-name"
                    required
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="e.g. Nadia Vance"
                    className="w-full border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="chk-phone" className="mb-1 block text-xs font-medium text-zinc-700">
                    Phone Number *
                  </label>
                  <input
                    id="chk-phone"
                    required
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="+1 415 555 0142"
                    className="w-full border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="chk-email" className="mb-1 block text-xs font-medium text-zinc-700">
                  Email Address (for order receipts)
                </label>
                <input
                  id="chk-email"
                  type="email"
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                  placeholder="nadia@example.com"
                  className="w-full border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="chk-address" className="mb-1 block text-xs font-medium text-zinc-700">
                  Delivery Address *
                </label>
                <input
                  id="chk-address"
                  required
                  value={deliveryAddress}
                  onChange={(e) => setDeliveryAddress(e.target.value)}
                  placeholder="420 Jackson Street, Apt 4B"
                  className="w-full border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="chk-city" className="mb-1 block text-xs font-medium text-zinc-700">
                  City *
                </label>
                <input
                  id="chk-city"
                  required
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="San Francisco"
                  className="w-full border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="chk-notes" className="mb-1 block text-xs font-medium text-zinc-700">
                  Delivery Notes (optional)
                </label>
                <textarea
                  id="chk-notes"
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Courier access instructions or gift note"
                  className="w-full border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
                />
              </div>

              <div className="space-y-2 pt-1">
                <span className="block text-xs font-medium text-zinc-700">Payment Method</span>
                <label className="flex cursor-pointer items-start gap-3 border border-zinc-200 p-3 hover:border-zinc-400">
                  <input
                    type="radio"
                    name="paymentMethod"
                    checked={paymentMethod === 'cod'}
                    onChange={() => setPaymentMethod('cod')}
                    className="mt-1"
                  />
                  <div>
                    <div className="text-sm font-medium text-zinc-900">Cash on Delivery (COD)</div>
                    <div className="text-xs text-zinc-500">
                      Pay upon courier delivery. Payment status remains Pending until verified on collection.
                    </div>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-3 border border-zinc-200 p-3 ${
                    gatewayConfigured ? 'cursor-pointer hover:border-zinc-400' : 'cursor-not-allowed bg-zinc-50 opacity-75'
                  }`}
                >
                  <input
                    type="radio"
                    name="paymentMethod"
                    disabled={!gatewayConfigured}
                    checked={paymentMethod === 'card'}
                    onChange={() => setPaymentMethod('card')}
                    className="mt-1"
                  />
                  <div>
                    <div className="text-sm font-medium text-zinc-900">Online Card Gateway (Stripe)</div>
                    <div className="text-xs text-zinc-500">
                      {gatewayConfigured
                        ? 'Verified server-side payment intent confirmation.'
                        : 'Awaiting STRIPE_SECRET_KEY configuration by administrator. Use Cash on Delivery.'}
                    </div>
                  </div>
                </label>
              </div>

              {error && (
                <p className="border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
                  {error}
                </p>
              )}
            </form>
          )}

          {step === 'confirmation' && confirmedResult && (
            <div className="space-y-5" data-testid="order-confirmation">
              <div className="flex items-start gap-3 border border-emerald-200 bg-emerald-50/70 p-4">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
                <div>
                  <h3 className="text-sm font-semibold text-zinc-900">Consolidated Order Placed</h3>
                  <p className="mt-1 text-xs text-zinc-700">
                    Reference: <strong className="font-mono">{confirmedResult.order.order_ref}</strong>
                  </p>
                  <p className="mt-0.5 text-xs text-zinc-600">
                    Payment Ref: <span className="font-mono">{confirmedResult.payment.payment_ref}</span> · Payment Status:{' '}
                    <span className="font-medium uppercase">{confirmedResult.order.payment_status}</span>
                  </p>
                </div>
              </div>

              <div className="border border-zinc-200">
                <div className="border-b border-zinc-200 bg-zinc-50 px-4 py-2.5 text-xs font-semibold text-zinc-700">
                  Order Line Items ({confirmedResult.items.length})
                </div>
                <div className="divide-y divide-zinc-100">
                  {confirmedResult.items.map((item) => (
                    <div key={item.id} className="flex items-center justify-between px-4 py-3 text-sm">
                      <div>
                        <div className="font-medium text-zinc-900">{item.product_name}</div>
                        <div className="text-xs text-zinc-500">
                          {item.variant_label} · Qty {item.quantity} × {formatCurrency(item.unit_price_cents)}
                        </div>
                      </div>
                      <span className="font-mono text-sm tabular-nums text-zinc-900">
                        {formatCurrency(item.line_total_cents)}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="space-y-1 border-t border-zinc-200 bg-zinc-50 px-4 py-3 text-xs">
                  <div className="flex justify-between text-zinc-600">
                    <span>Subtotal</span>
                    <span className="font-mono tabular-nums">{formatCurrency(confirmedResult.order.subtotal_cents)}</span>
                  </div>
                  <div className="flex justify-between text-zinc-600">
                    <span>Delivery</span>
                    <span className="font-mono tabular-nums">{formatCurrency(confirmedResult.order.delivery_cents)}</span>
                  </div>
                  <div className="flex justify-between pt-1 text-sm font-semibold text-zinc-900">
                    <span>Final Total</span>
                    <span className="font-mono tabular-nums">{formatCurrency(confirmedResult.order.total_cents)}</span>
                  </div>
                </div>
              </div>

              <div className="border border-zinc-200 p-4 text-xs text-zinc-600">
                <div className="font-semibold text-zinc-900">Delivery Recipient</div>
                <div className="mt-1">{confirmedResult.order.customer_name} · {confirmedResult.order.customer_phone}</div>
                <div>{confirmedResult.order.delivery_address}, {confirmedResult.order.city}</div>
              </div>

              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex w-full items-center justify-center gap-2 border border-zinc-300 bg-white px-4 py-2.5 text-sm font-medium text-zinc-800 hover:bg-zinc-50"
              >
                <Printer className="h-4 w-4" />
                <span>Print Order Receipt</span>
              </button>
            </div>
          )}
        </div>

        {step !== 'confirmation' && cart.items.length > 0 && (
          <div className="border-t border-zinc-200 bg-zinc-50 px-6 py-4">
            <div className="space-y-1.5 text-xs">
              <div className="flex justify-between text-zinc-600">
                <span>Subtotal</span>
                <span className="font-mono tabular-nums">{formatCurrency(cart.subtotalCents)}</span>
              </div>
              <div className="flex justify-between text-zinc-600">
                <span>Delivery</span>
                <span className="font-mono tabular-nums">
                  {cart.deliveryCents === 0 ? 'Complimentary' : formatCurrency(cart.deliveryCents)}
                </span>
              </div>
              <div className="flex justify-between border-t border-zinc-200 pt-2 text-sm font-semibold text-zinc-900">
                <span>Total</span>
                <span className="font-mono tabular-nums">{formatCurrency(cart.totalCents)}</span>
              </div>
            </div>

            {step === 'cart' ? (
              <button
                type="button"
                onClick={() => setStep('checkout')}
                className="mt-4 w-full bg-zinc-900 px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-zinc-800"
              >
                Proceed to Consolidated Checkout
              </button>
            ) : (
              <div className="mt-4 flex gap-3">
                <button
                  type="button"
                  onClick={() => setStep('cart')}
                  className="border border-zinc-300 bg-white px-4 py-3 text-sm font-medium text-zinc-700 hover:bg-zinc-100"
                >
                  Back
                </button>
                <button
                  type="submit"
                  form="consolidated-checkout-form"
                  disabled={submitting}
                  className="flex-1 bg-zinc-900 px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-zinc-800 disabled:bg-zinc-400"
                >
                  {submitting ? 'Placing Consolidated Order...' : 'Place Consolidated Order'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
