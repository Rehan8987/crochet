import React, { useEffect, useMemo, useState } from 'react';
import { Minus, Package, Plus, Truck, X } from 'lucide-react';
import { formatCurrency, parseStringList, parseVariants } from '../api';
import { Product } from '../types';

interface Props {
  product: Product | null;
  relatedProducts?: Product[];
  onSelectProduct?: (product: Product) => void;
  onClose: () => void;
  onAddToCart: (product: Product, variantLabel: string, quantity: number) => Promise<void>;
}

export const ProductDetailModal: React.FC<Props> = ({
  product,
  relatedProducts = [],
  onSelectProduct,
  onClose,
  onAddToCart,
}) => {
  const variants = useMemo(() => (product ? parseVariants(product.variants_json) : ['Standard']), [product]);
  const colors = useMemo(() => (product ? parseStringList(product.colors_json) : []), [product]);
  const sizes = useMemo(() => (product ? parseStringList(product.sizes_json) : []), [product]);
  const gallery = useMemo(() => {
    if (!product) return [];
    const parsed = parseStringList(product.gallery_json);
    const list = parsed.length > 0 ? parsed : product.image_url ? [product.image_url] : [];
    if (product.image_url && !list.includes(product.image_url)) {
      list.unshift(product.image_url);
    }
    return list;
  }, [product]);

  const [selectedVariant, setSelectedVariant] = useState(variants[0]);
  const [selectedColor, setSelectedColor] = useState('');
  const [selectedSize, setSelectedSize] = useState('');
  const [activeImage, setActiveImage] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    if (product) {
      const v = parseVariants(product.variants_json);
      const c = parseStringList(product.colors_json);
      const s = parseStringList(product.sizes_json);
      setSelectedVariant(v[0]);
      setSelectedColor(c[0] ?? '');
      setSelectedSize(s[0] ?? '');
      setActiveImage(product.image_url || '');
      setQuantity(1);
      setError('');
      setImgError(false);
    }
  }, [product]);

  if (!product) return null;

  const isMadeToOrder = product.availability_type === 'made_to_order' || product.availability_type === 'customizable';
  const outOfStock = !product.is_available || (!isMadeToOrder && product.stock_qty <= 0);
  const maxOrderQty = isMadeToOrder ? 20 : Math.max(1, product.stock_qty);

  const availabilityLabel =
    product.availability_type === 'made_to_order'
      ? 'Made to Order'
      : product.availability_type === 'customizable'
        ? 'Customizable'
        : 'Ready-Made';

  async function handleAdd() {
    if (!product) return;
    setError('');
    setAdding(true);
    try {
      const optionParts = [selectedVariant];
      if (selectedColor && !selectedVariant.toLowerCase().includes(selectedColor.toLowerCase())) {
        optionParts.push(selectedColor);
      }
      if (selectedSize && !selectedVariant.toLowerCase().includes(selectedSize.toLowerCase())) {
        optionParts.push(selectedSize);
      }
      await onAddToCart(product, optionParts.join(' · '), quantity);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add item to bag.');
    } finally {
      setAdding(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pdp-title"
    >
      <div className="relative flex max-h-[92vh] w-full max-w-4xl flex-col overflow-y-auto border border-zinc-200 bg-white shadow-xl">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close product details"
          className="absolute top-4 right-4 z-10 flex h-10 w-10 items-center justify-center border border-zinc-200 bg-white text-zinc-700 transition-colors hover:bg-zinc-100"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="grid grid-cols-1 md:grid-cols-2">
          <div className="flex flex-col bg-zinc-50 border-b border-zinc-200 md:border-b-0 md:border-r">
            <div className="aspect-[4/3] w-full flex-1 bg-zinc-100">
              {(activeImage || product.image_url) && !imgError ? (
                <img
                  src={activeImage || product.image_url}
                  alt={product.name}
                  referrerPolicy="no-referrer"
                  onError={() => setImgError(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2 bg-zinc-100 text-zinc-500">
                  <Package className="h-8 w-8" />
                  <span className="text-xs font-medium">{product.name}</span>
                </div>
              )}
            </div>
            {gallery.length > 1 && (
              <div className="flex gap-2 overflow-x-auto border-t border-zinc-200 bg-white p-3">
                {gallery.map((imgUrl, idx) => (
                  <button
                    key={`${imgUrl}-${idx}`}
                    type="button"
                    onClick={() => {
                      setImgError(false);
                      setActiveImage(imgUrl);
                    }}
                    aria-label={`View photo ${idx + 1} of ${product.name}`}
                    className={`h-14 w-14 shrink-0 overflow-hidden border ${
                      (activeImage || product.image_url) === imgUrl ? 'border-zinc-900 ring-1 ring-zinc-900' : 'border-zinc-200'
                    }`}
                  >
                    <img src={imgUrl} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-col justify-between p-6 md:p-8">
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 pr-8">
                <span>{product.category_name || 'Crochet Craft'}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{product.sku}</span>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-zinc-800">{availabilityLabel}</span>
              </div>

              <h2 id="pdp-title" className="font-display text-2xl font-semibold text-zinc-900">
                {product.name}
              </h2>

              <div className="flex items-baseline gap-3">
                <span className="font-mono text-xl font-semibold tabular-nums text-zinc-900">
                  {formatCurrency(product.price_cents)}
                </span>
                {product.compare_at_price_cents && product.compare_at_price_cents > product.price_cents && (
                  <span className="font-mono text-sm text-zinc-400 line-through tabular-nums">
                    {formatCurrency(product.compare_at_price_cents)}
                  </span>
                )}
              </div>

              <p className="text-sm leading-relaxed text-zinc-600">{product.description}</p>

              {/* Variant selection */}
              <div className="space-y-2 pt-1">
                <label className="block text-xs font-medium text-zinc-700">Style / Edition</label>
                <div className="flex flex-wrap gap-2">
                  {variants.map((variant) => (
                    <button
                      key={variant}
                      type="button"
                      onClick={() => setSelectedVariant(variant)}
                      className={`border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                        selectedVariant === variant
                          ? 'border-zinc-900 bg-zinc-900 text-white'
                          : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400'
                      }`}
                    >
                      {variant}
                    </button>
                  ))}
                </div>
              </div>

              {colors.length > 0 && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-zinc-700">Yarn Color</label>
                  <div className="flex flex-wrap gap-1.5">
                    {colors.map((color) => (
                      <button
                        key={color}
                        type="button"
                        onClick={() => setSelectedColor(color)}
                        className={`border px-2.5 py-1 text-xs whitespace-nowrap transition-colors ${
                          selectedColor === color
                            ? 'border-zinc-900 bg-zinc-900 text-white'
                            : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400'
                        }`}
                      >
                        {color}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {sizes.length > 0 && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-zinc-700">Size / Dimensions</label>
                  <div className="flex flex-wrap gap-1.5">
                    {sizes.map((size) => (
                      <button
                        key={size}
                        type="button"
                        onClick={() => setSelectedSize(size)}
                        className={`border px-2.5 py-1 text-xs whitespace-nowrap transition-colors ${
                          selectedSize === size
                            ? 'border-zinc-900 bg-zinc-900 text-white'
                            : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400'
                        }`}
                      >
                        {size}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Crochet craft specs */}
              <div className="space-y-1.5 border-t border-zinc-100 pt-3 text-xs text-zinc-600">
                {product.materials && (
                  <div>
                    <strong className="font-medium text-zinc-900">Yarn &amp; Materials:</strong> {product.materials}
                  </div>
                )}
                {product.dimensions && (
                  <div>
                    <strong className="font-medium text-zinc-900">Measurements:</strong> {product.dimensions}
                  </div>
                )}
                {product.care_instructions && (
                  <div>
                    <strong className="font-medium text-zinc-900">Care Guide:</strong> {product.care_instructions}
                  </div>
                )}
                <div className="flex items-center gap-1.5 text-zinc-700 pt-1">
                  <Truck className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  <span>{product.preparation_time || 'Dispatches in 1–2 business days'}</span>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-zinc-100 pt-4">
                <span className="text-xs font-medium text-zinc-600">
                  {outOfStock
                    ? 'Out of stock'
                    : isMadeToOrder
                      ? `${availabilityLabel} · Crafted for your order`
                      : product.stock_qty <= 5
                        ? `Low stock · ${product.stock_qty} ready`
                        : `${product.stock_qty} ready to ship`}
                </span>
                <div className="flex items-center border border-zinc-200">
                  <button
                    type="button"
                    aria-label="Decrease quantity"
                    disabled={quantity <= 1}
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    className="flex h-10 w-10 items-center justify-center text-zinc-700 hover:bg-zinc-50 disabled:opacity-40"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <span className="w-10 text-center font-mono text-sm tabular-nums">{quantity}</span>
                  <button
                    type="button"
                    aria-label="Increase quantity"
                    disabled={outOfStock || quantity >= maxOrderQty}
                    onClick={() => setQuantity((q) => Math.min(maxOrderQty, q + 1))}
                    className="flex h-10 w-10 items-center justify-center text-zinc-700 hover:bg-zinc-50 disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {error && (
                <p className="border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
                  {error}
                </p>
              )}
            </div>

            <div className="mt-6">
              <button
                type="button"
                disabled={outOfStock || adding}
                onClick={handleAdd}
                className="w-full bg-zinc-900 px-6 py-3.5 text-sm font-medium text-white transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:bg-zinc-300"
              >
                {outOfStock
                  ? 'Currently Unavailable'
                  : adding
                    ? 'Adding to Bag...'
                    : `Add to Bag · ${formatCurrency(product.price_cents * quantity)}`}
              </button>
            </div>
          </div>
        </div>

        {/* Related Handmade Pieces */}
        {relatedProducts.length > 0 && onSelectProduct && (
          <div className="border-t border-zinc-200 bg-zinc-50 p-6">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
              Pairs Well With
            </h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {relatedProducts.slice(0, 3).map((rel) => (
                <button
                  key={rel.id}
                  type="button"
                  onClick={() => onSelectProduct(rel)}
                  className="flex items-center gap-3 border border-zinc-200 bg-white p-2.5 text-left transition-colors hover:border-zinc-400"
                >
                  <img
                    src={rel.image_url}
                    alt={rel.name}
                    referrerPolicy="no-referrer"
                    className="h-14 w-14 shrink-0 border border-zinc-100 object-cover"
                  />
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-zinc-900">{rel.name}</div>
                    <div className="mt-0.5 font-mono text-xs text-zinc-600">{formatCurrency(rel.price_cents)}</div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
