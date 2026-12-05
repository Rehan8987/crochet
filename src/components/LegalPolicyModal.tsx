import React from 'react';
import { X } from 'lucide-react';

export type PolicyTab = 'privacy' | 'terms' | 'shipping' | 'returns';

interface Props {
  openTab: PolicyTab | null;
  storeName: string;
  supportEmail: string;
  deliveryFeeFormatted: string;
  freeThresholdFormatted: string;
  onSelectTab: (tab: PolicyTab) => void;
  onClose: () => void;
}

const TABS: Array<{ id: PolicyTab; label: string }> = [
  { id: 'privacy', label: 'Privacy Policy' },
  { id: 'terms', label: 'Terms & Conditions' },
  { id: 'shipping', label: 'Shipping & Delivery' },
  { id: 'returns', label: 'Returns & Refunds' },
];

export const LegalPolicyModal: React.FC<Props> = ({
  openTab,
  storeName,
  supportEmail,
  deliveryFeeFormatted,
  freeThresholdFormatted,
  onSelectTab,
  onClose,
}) => {
  if (!openTab) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Store Legal & Customer Policies"
    >
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col border border-zinc-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-zinc-200 px-6 py-4">
          <h2 className="font-display text-xl font-semibold text-zinc-900">Store Policies &amp; Legal Information</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close policies"
            className="flex h-9 w-9 items-center justify-center border border-zinc-200 text-zinc-700 hover:bg-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap gap-1 border-b border-zinc-200 bg-zinc-50 px-6 py-2.5">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onSelectTab(t.id)}
              className={`border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                openTab === t.id
                  ? 'border-zinc-900 bg-zinc-900 text-white'
                  : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-6 text-xs leading-relaxed text-zinc-700 space-y-4">
          {openTab === 'privacy' && (
            <>
              <h3 className="text-sm font-semibold text-zinc-900">Privacy Policy — {storeName}</h3>
              <p>
                {storeName} collects only the customer information necessary to prepare, fulfill, and support handmade crochet orders: full name, delivery address, city, telephone number, optional email address, order items, and support ticket messages.
              </p>
              <p>
                We do not sell, rent, or trade customer personal details to third-party advertisers. Order and customer records are stored in an encrypted-transport, access-controlled business database managed solely by administrator AMINA MALIK.
              </p>
              <p>
                Session identifiers for shopping bags use temporary browser session storage so independent shoppers are never merged across shared networks. Customers may request record correction or support assistance anytime via {supportEmail}.
              </p>
            </>
          )}

          {openTab === 'terms' && (
            <>
              <h3 className="text-sm font-semibold text-zinc-900">Terms &amp; Conditions</h3>
              <p>
                All crochet bags, bouquets, keychains, amigurumi dolls, and blankets listed on {storeName} are crafted by hand. Minor artisanal variations in stitch tension and natural yarn dye lots are inherent characteristics of handmade crochet work.
              </p>
              <p>
                Placing an order generates one consolidated order reference covering all items in your bag. Cash on Delivery orders are confirmed immediately upon checkout and verified upon courier collection. Online card payments are processed only when Stripe checkout is enabled and verified server-side.
              </p>
              <p>
                All prices are listed in USD. We reserve the right to contact customers if a made-to-order yarn color or custom dimension requires confirmation prior to crafting.
              </p>
            </>
          )}

          {openTab === 'shipping' && (
            <>
              <h3 className="text-sm font-semibold text-zinc-900">Shipping &amp; Handcraft Preparation Policy</h3>
              <p>
                <strong>Ready-Made Crochet Pieces:</strong> Dispatched within 1–2 business days from confirmation.
              </p>
              <p>
                <strong>Made-to-Order &amp; Customizable Pieces:</strong> Crafted sequentially upon order placement. Standard handcraft lead time is 2–7 business days depending on stitch complexity, as stated on each product detail page.
              </p>
              <p>
                <strong>Delivery Rates:</strong> Standard tracked courier delivery is {deliveryFeeFormatted}, or complimentary on orders over {freeThresholdFormatted}.
              </p>
            </>
          )}

          {openTab === 'returns' && (
            <>
              <h3 className="text-sm font-semibold text-zinc-900">Returns, Exchanges &amp; Refunds Policy</h3>
              <p>
                Unused ready-made crochet items in original condition with maker tags intact may be requested for return or exchange within 14 days of delivery.
              </p>
              <p>
                Custom-colored or personalized made-to-order commissions are eligible for replacement or refund if an item arrives damaged, defective, or incorrect. Please submit a support or complaint ticket with your order reference and photo attachment within 7 days of receipt.
              </p>
              <p>
                Approved refunds are logged and reconciled directly against your payment reference by {storeName} administration ({supportEmail}).
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
