import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Menu, Package, Search, ShoppingBag, X } from 'lucide-react';
import { apiRequest, formatCurrency, parseVariants } from './api';
import { AdminDashboard } from './components/AdminDashboard';
import { CartDrawer } from './components/CartDrawer';
import { CustomerPortal } from './components/CustomerPortal';
import { LegalPolicyModal, PolicyTab } from './components/LegalPolicyModal';
import { ProductDetailModal } from './components/ProductDetailModal';
import { AdminUser, CartState, Category, CustomerUser, Product } from './types';

type AppView = 'storefront' | 'portal' | 'admin';
type SortOption = 'featured' | 'price_asc' | 'price_desc' | 'newest';
type AvailabilityFilter = 'all' | 'ready_made' | 'made_to_order' | 'in_stock';

export default function App() {
  const [view, setView] = useState<AppView>('storefront');
  const [portalTab, setPortalTab] = useState<'track' | 'support' | 'account'>('track');
  const [policyTab, setPolicyTab] = useState<PolicyTab | null>(null);

  const [config, setConfig] = useState<Record<string, string>>({});
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [gatewayConfigured, setGatewayConfigured] = useState(false);
  const [loadingStore, setLoadingStore] = useState(true);
  const [announcementDismissed, setAnnouncementDismissed] = useState(false);

  const [selectedCategoryId, setSelectedCategoryId] = useState<number | 'all'>('all');
  const [availabilityFilter, setAvailabilityFilter] = useState<AvailabilityFilter>('all');
  const [sortBy, setSortBy] = useState<SortOption>('featured');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [cartToast, setCartToast] = useState('');

  const [cart, setCart] = useState<CartState>({
    cartId: '',
    items: [],
    itemCount: 0,
    subtotalCents: 0,
    deliveryCents: 0,
    totalCents: 0,
  });

  const [customerUser, setCustomerUser] = useState<CustomerUser | null>(null);
  const [adminUser, setAdminUser] = useState<AdminUser | null>(null);

  const loadStorefront = useCallback(async () => {
    try {
      const data = await apiRequest<{
        config: Record<string, string>;
        categories: Category[];
        products: Product[];
        gatewayConfigured: boolean;
      }>('/api/storefront/init');
      setConfig(data.config);
      setCategories(data.categories);
      setProducts(data.products);
      setGatewayConfigured(data.gatewayConfigured);
    } finally {
      setLoadingStore(false);
    }
  }, []);

  const loadCart = useCallback(async () => {
    try {
      const c = await apiRequest<CartState>('/api/cart');
      setCart(c);
    } catch {
      // ignore initial cart errors
    }
  }, []);

  useEffect(() => {
    void loadStorefront();
    void loadCart();
  }, [loadStorefront, loadCart]);

  // Open ?product=<slug> directly if linked from sitemap or share URL
  useEffect(() => {
    if (products.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const slug = params.get('product');
    if (slug && !selectedProduct) {
      const matched = products.find((p) => p.slug === slug);
      if (matched) setSelectedProduct(matched);
    }
  }, [products]);

  // Dynamic canonical link & Product Schema.org JSON-LD for SEO
  useEffect(() => {
    const canonicalHref =
      window.location.origin +
      window.location.pathname +
      (selectedProduct ? `?product=${encodeURIComponent(selectedProduct.slug)}` : '');
    let link = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
    if (!link) {
      link = document.createElement('link');
      link.rel = 'canonical';
      document.head.appendChild(link);
    }
    link.href = canonicalHref;

    const existingJsonLd = document.getElementById('dynamic-product-jsonld');
    if (existingJsonLd) existingJsonLd.remove();

    if (products.length > 0) {
      const targetList = selectedProduct ? [selectedProduct] : products.slice(0, 6);
      const schemaPayload = selectedProduct
        ? {
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: selectedProduct.name,
            sku: selectedProduct.sku,
            description: selectedProduct.description,
            image: selectedProduct.image_url ? `${window.location.origin}${selectedProduct.image_url}` : undefined,
            brand: { '@type': 'Brand', name: config.store_name || 'Maison Apex Crochet' },
            offers: {
              '@type': 'Offer',
              priceCurrency: 'USD',
              price: (selectedProduct.price_cents / 100).toFixed(2),
              availability:
                selectedProduct.is_available &&
                (selectedProduct.availability_type !== 'ready_made' || selectedProduct.stock_qty > 0)
                  ? 'https://schema.org/InStock'
                  : 'https://schema.org/OutOfStock',
            },
          }
        : {
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            name: 'Maison Apex Crochet Catalogue',
            itemListElement: targetList.map((p, idx) => ({
              '@type': 'ListItem',
              position: idx + 1,
              item: {
                '@type': 'Product',
                name: p.name,
                sku: p.sku,
                offers: {
                  '@type': 'Offer',
                  priceCurrency: 'USD',
                  price: (p.price_cents / 100).toFixed(2),
                },
              },
            })),
          };
      const script = document.createElement('script');
      script.id = 'dynamic-product-jsonld';
      script.type = 'application/ld+json';
      script.textContent = JSON.stringify(schemaPayload);
      document.head.appendChild(script);
    }
  }, [products, selectedProduct, config.store_name]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = products.filter((p) => {
      if (selectedCategoryId !== 'all' && p.category_id !== selectedCategoryId) {
        return false;
      }
      if (availabilityFilter === 'ready_made' && p.availability_type !== 'ready_made') {
        return false;
      }
      if (
        availabilityFilter === 'made_to_order' &&
        p.availability_type !== 'made_to_order' &&
        p.availability_type !== 'customizable'
      ) {
        return false;
      }
      if (availabilityFilter === 'in_stock' && (!p.is_available || p.stock_qty <= 0)) {
        return false;
      }
      if (q) {
        const hay = `${p.name} ${p.sku} ${p.description} ${p.materials ?? ''} ${p.category_name ?? ''}`.toLowerCase();
        return hay.includes(q);
      }
      return true;
    });

    if (sortBy === 'price_asc') {
      return [...list].sort((a, b) => a.price_cents - b.price_cents);
    }
    if (sortBy === 'price_desc') {
      return [...list].sort((a, b) => b.price_cents - a.price_cents);
    }
    if (sortBy === 'newest') {
      return [...list].sort((a, b) => b.id - a.id);
    }
    return [...list].sort((a, b) => b.is_featured - a.is_featured || a.display_order - b.display_order);
  }, [products, selectedCategoryId, availabilityFilter, sortBy, searchQuery]);

  const relatedProducts = useMemo(() => {
    if (!selectedProduct) return [];
    return products
      .filter((p) => p.id !== selectedProduct.id)
      .sort((a, b) => (a.category_id === selectedProduct.category_id ? -1 : 1) - (b.category_id === selectedProduct.category_id ? -1 : 1))
      .slice(0, 3);
  }, [products, selectedProduct]);

  async function handleAddToCart(product: Product, variantLabel: string, quantity: number) {
    const updated = await apiRequest<CartState>('/api/cart/items', {
      method: 'POST',
      auth: customerUser ? 'customer' : 'none',
      body: {
        productId: product.id,
        variantLabel,
        quantity,
      },
    });
    setCart(updated);
    setCartToast(`Added ${quantity} × ${product.name} to bag`);
    window.setTimeout(() => setCartToast(''), 2600);
  }

  async function handleUpdateCartQty(itemId: number, quantity: number) {
    const updated = await apiRequest<CartState>(`/api/cart/items/${itemId}`, {
      method: 'PATCH',
      body: { quantity },
    });
    setCart(updated);
  }

  async function handleRemoveCartItem(itemId: number) {
    const updated = await apiRequest<CartState>(`/api/cart/items/${itemId}`, {
      method: 'DELETE',
    });
    setCart(updated);
  }

  if (view === 'admin') {
    return (
      <AdminDashboard
        adminUser={adminUser}
        onAdminAuth={setAdminUser}
        onExitAdmin={() => setView('storefront')}
        onStoreChanged={() => {
          void loadStorefront();
        }}
      />
    );
  }

  const storeName = config.store_name || 'Maison Apex Crochet';
  const showBanner = config.announcement_enabled !== 'false' && !announcementDismissed && Boolean(config.announcement_text);

  return (
    <div className="min-h-screen bg-white text-zinc-900">
      {/* Slim Dismissible Announcement Bar */}
      {showBanner && (
        <div className="flex h-9 items-center justify-between bg-zinc-900 px-6 text-xs text-white no-print">
          <span className="mx-auto truncate text-center font-medium">{config.announcement_text}</span>
          <button
            type="button"
            onClick={() => setAnnouncementDismissed(true)}
            aria-label="Dismiss announcement"
            className="ml-3 shrink-0 text-zinc-300 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Top Bar Contract: 3 Zones (Brand — 5 Nav Links — 1 Primary Action) */}
      <header className="sticky top-0 z-30 border-b border-zinc-200 bg-white/95 backdrop-blur-xs no-print">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-8 px-6 py-4">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setView('storefront');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="font-display text-xl font-semibold tracking-tight text-zinc-900 whitespace-nowrap shrink-0"
          >
            {storeName}
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-zinc-600" aria-label="Main Navigation">
            <a
              href="#catalogue"
              onClick={(e) => {
                e.preventDefault();
                setView('storefront');
                setTimeout(() => document.getElementById('catalogue')?.scrollIntoView({ behavior: 'smooth' }), 30);
              }}
              className="whitespace-nowrap shrink-0 transition-colors hover:text-zinc-900 hover:underline underline-offset-4"
            >
              Shop
            </a>
            <a
              href="#craftsmanship"
              onClick={(e) => {
                e.preventDefault();
                setView('storefront');
                setTimeout(() => document.getElementById('craftsmanship')?.scrollIntoView({ behavior: 'smooth' }), 30);
              }}
              className="whitespace-nowrap shrink-0 transition-colors hover:text-zinc-900 hover:underline underline-offset-4"
            >
              Collections
            </a>
            <button
              type="button"
              onClick={() => {
                setPortalTab('track');
                setView('portal');
              }}
              className="whitespace-nowrap shrink-0 transition-colors hover:text-zinc-900 hover:underline underline-offset-4"
            >
              Track Order
            </button>
            <button
              type="button"
              onClick={() => {
                setPortalTab('support');
                setView('portal');
              }}
              className="whitespace-nowrap shrink-0 transition-colors hover:text-zinc-900 hover:underline underline-offset-4"
            >
              Support
            </button>
            <button
              type="button"
              onClick={() => {
                setPortalTab('account');
                setView('portal');
              }}
              className="whitespace-nowrap shrink-0 transition-colors hover:text-zinc-900 hover:underline underline-offset-4"
            >
              {customerUser ? customerUser.name.split(' ')[0] : 'Account'}
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="inline-flex items-center gap-2 bg-zinc-900 px-4 py-2 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-zinc-800"
            >
              <ShoppingBag className="h-3.5 w-3.5" />
              <span>Bag ({cart.itemCount})</span>
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle mobile menu"
              className="flex h-9 w-9 items-center justify-center border border-zinc-200 text-zinc-700 md:hidden"
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <div className="border-t border-zinc-200 bg-white px-6 py-4 md:hidden">
            <div className="flex flex-col gap-3 text-sm font-medium text-zinc-700">
              <button
                type="button"
                onClick={() => {
                  setView('storefront');
                  setMobileMenuOpen(false);
                }}
                className="text-left"
              >
                Shop Catalogue
              </button>
              <button
                type="button"
                onClick={() => {
                  setPortalTab('track');
                  setView('portal');
                  setMobileMenuOpen(false);
                }}
                className="text-left"
              >
                Track Order
              </button>
              <button
                type="button"
                onClick={() => {
                  setPortalTab('support');
                  setView('portal');
                  setMobileMenuOpen(false);
                }}
                className="text-left"
              >
                Support &amp; Complaints
              </button>
              <button
                type="button"
                onClick={() => {
                  setPortalTab('account');
                  setView('portal');
                  setMobileMenuOpen(false);
                }}
                className="text-left"
              >
                {customerUser ? `Account (${customerUser.name})` : 'Customer Sign In'}
              </button>
            </div>
          </div>
        )}
      </header>

      {cartToast && (
        <div className="fixed bottom-5 right-5 z-40 border border-zinc-200 bg-zinc-900 px-4 py-3 text-xs font-medium text-white shadow-lg">
          {cartToast}
        </div>
      )}

      {view === 'portal' ? (
        <CustomerPortal initialTab={portalTab} customerUser={customerUser} onCustomerAuth={setCustomerUser} />
      ) : (
        <main id="top">
          {/* Section 1: Editorial Split Hero */}
          <section className="mx-auto max-w-7xl px-6 pt-8 pb-12">
            <div className="grid grid-cols-1 items-stretch border border-zinc-200 bg-zinc-50 lg:grid-cols-12">
              <div className="flex flex-col justify-center p-8 lg:col-span-5 lg:p-12">
                <p className="text-xs font-medium text-zinc-500">
                  {config.hero_kicker || 'Handmade Crochet Atelier · Small-Batch Cotton'}
                </p>
                <h1
                  className="mt-3 font-display text-3xl font-semibold tracking-tight text-zinc-900 sm:text-4xl lg:text-5xl"
                  style={{ textWrap: 'balance' }}
                >
                  {config.hero_title || 'Handcrafted Crochet Pieces Made Stitch by Stitch'}
                </h1>
                <p className="mt-4 max-w-md text-sm leading-relaxed text-zinc-600">
                  {config.hero_subtitle ||
                    'Bespoke granny-square totes, everlasting floral bouquets, amigurumi companions, and heirloom throws crocheted with 100% combed cotton.'}
                </p>
                <div className="mt-8">
                  <a
                    href="#catalogue"
                    className="inline-block bg-zinc-900 px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-zinc-800"
                  >
                    Explore Crochet Collection
                  </a>
                </div>
              </div>
              <div className="aspect-[16/9] lg:aspect-auto lg:col-span-7">
                <img
                  src={config.hero_image_url || '/src/assets/images/hero_crochet_atelier_1796502422280.jpg'}
                  alt="Maison Apex Handmade Crochet Atelier"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              </div>
            </div>
          </section>

          {/* Section 2: Catalogue & Multi-Item Shopping */}
          <section id="catalogue" className="mx-auto max-w-7xl px-6 py-10">
            <div className="mb-6 flex flex-col justify-between gap-4 border-b border-zinc-200 pb-5 md:flex-row md:items-end">
              <div>
                <h2 className="font-display text-2xl font-semibold text-zinc-900">Handmade Crochet Catalogue</h2>
                <p className="mt-1 text-sm text-zinc-500">
                  Combine bags, bouquets, charms, amigurumi, and throws into one consolidated order.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                  <input
                    type="search"
                    aria-label="Search crochet catalogue"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search crochet items or yarn..."
                    className="w-52 border border-zinc-300 bg-white py-2 pr-3 pl-8 text-xs text-zinc-900 focus:border-zinc-900 focus:outline-none"
                  />
                </div>
                <select
                  aria-label="Filter by availability"
                  value={availabilityFilter}
                  onChange={(e) => setAvailabilityFilter(e.target.value as AvailabilityFilter)}
                  className="border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-800 focus:border-zinc-900 focus:outline-none"
                >
                  <option value="all">All Availability</option>
                  <option value="ready_made">Ready-Made</option>
                  <option value="made_to_order">Made-to-Order &amp; Custom</option>
                  <option value="in_stock">In Stock Now</option>
                </select>
                <select
                  aria-label="Sort crochet products"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortOption)}
                  className="border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-800 focus:border-zinc-900 focus:outline-none"
                >
                  <option value="featured">Sort: Featured</option>
                  <option value="price_asc">Price: Low to High</option>
                  <option value="price_desc">Price: High to Low</option>
                  <option value="newest">Sort: Newest</option>
                </select>
              </div>
            </div>

            {/* Category Filter Tabs */}
            <div className="mb-8 flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Product categories">
              <button
                type="button"
                onClick={() => setSelectedCategoryId('all')}
                className={`border px-3.5 py-2 text-xs font-medium whitespace-nowrap transition-colors ${
                  selectedCategoryId === 'all'
                    ? 'border-zinc-900 bg-zinc-900 text-white'
                    : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400'
                }`}
              >
                All Crochet
              </button>
              {categories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSelectedCategoryId(cat.id)}
                  className={`border px-3.5 py-2 text-xs font-medium whitespace-nowrap transition-colors ${
                    selectedCategoryId === cat.id
                      ? 'border-zinc-900 bg-zinc-900 text-white'
                      : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400'
                  }`}
                >
                  {cat.name}
                </button>
              ))}
            </div>

            {loadingStore ? (
              <div className="grid grid-cols-1 gap-8 sm:grid-cols-2 lg:grid-cols-3">
                {[1, 2, 3].map((n) => (
                  <div key={n} className="h-80 animate-pulse border border-zinc-200 bg-zinc-50" />
                ))}
              </div>
            ) : filteredProducts.length === 0 ? (
              <div className="border border-zinc-200 bg-zinc-50 p-12 text-center text-sm text-zinc-500">
                No products match your current filter.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-8 sm:grid-cols-2 lg:grid-cols-3">
                {filteredProducts.map((product) => {
                  const variants = parseVariants(product.variants_json);
                  const isMadeToOrder =
                    product.availability_type === 'made_to_order' || product.availability_type === 'customizable';
                  const outOfStock = !product.is_available || (!isMadeToOrder && product.stock_qty <= 0);
                  const stockNote = outOfStock
                    ? 'Out of stock'
                    : product.availability_type === 'made_to_order'
                      ? 'Made to order'
                      : product.availability_type === 'customizable'
                        ? 'Customizable'
                        : `${product.stock_qty} in stock`;
                  return (
                    <article
                      key={product.id}
                      className="group flex flex-col justify-between border border-zinc-200 bg-white transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md"
                    >
                      <div>
                        <button
                          type="button"
                          onClick={() => setSelectedProduct(product)}
                          aria-label={`Inspect ${product.name}`}
                          className="block aspect-[4/3] w-full overflow-hidden bg-zinc-50 text-left"
                        >
                          {product.image_url ? (
                            <img
                              src={product.image_url}
                              alt={product.name}
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                            />
                          ) : (
                            <div className="flex h-full items-center justify-center text-zinc-400">
                              <Package className="h-8 w-8" />
                            </div>
                          )}
                        </button>

                        <div className="p-5">
                          <div className="flex items-center justify-between gap-2 text-xs text-zinc-500">
                            <span className="truncate">{product.category_name || 'Crochet Craft'}</span>
                            <span className="font-mono shrink-0">{stockNote}</span>
                          </div>
                          <h3 className="mt-1.5 text-base font-semibold text-zinc-900">
                            <button
                              type="button"
                              onClick={() => setSelectedProduct(product)}
                              className="text-left hover:underline underline-offset-4"
                            >
                              {product.name}
                            </button>
                          </h3>
                          <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-zinc-600">
                            {product.description}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-between border-t border-zinc-100 px-5 py-4">
                        <div className="flex items-baseline gap-2">
                          <span className="font-mono text-sm font-semibold tabular-nums text-zinc-900">
                            {formatCurrency(product.price_cents)}
                          </span>
                          {product.compare_at_price_cents && product.compare_at_price_cents > product.price_cents && (
                            <span className="font-mono text-xs text-zinc-400 line-through tabular-nums">
                              {formatCurrency(product.compare_at_price_cents)}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedProduct(product)}
                            className="border border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-700 hover:border-zinc-400"
                          >
                            Details
                          </button>
                          <button
                            type="button"
                            disabled={outOfStock}
                            onClick={() => handleAddToCart(product, variants[0], 1)}
                            aria-label={`Add ${product.name} to bag`}
                            className="bg-zinc-900 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:bg-zinc-300"
                          >
                            {outOfStock ? 'Sold Out' : 'Add'}
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 3: Craftsmanship & Commercial Standards */}
          <section id="craftsmanship" className="border-t border-zinc-200 bg-zinc-50 py-14">
            <div className="mx-auto grid max-w-7xl grid-cols-1 gap-8 px-6 md:grid-cols-3">
              <div>
                <h3 className="text-sm font-semibold text-zinc-900">01. Consolidated Single-Order Checkout</h3>
                <p className="mt-2 text-xs leading-relaxed text-zinc-600">
                  Combine any number of items and quantities into a single bag and receive one unified order reference and itemized invoice.
                </p>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-zinc-900">02. Real-Time Inventory Allocation</h3>
                <p className="mt-2 text-xs leading-relaxed text-zinc-600">
                  Every product displays verified warehouse stock levels. Cash on Delivery orders are held securely and verified upon fulfillment.
                </p>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-zinc-900">03. Direct Customer Care &amp; Receipts</h3>
                <p className="mt-2 text-xs leading-relaxed text-zinc-600">
                  Download your personal order records anytime, inspect delivery progress, or open a tracked support ticket directly with our team.
                </p>
              </div>
            </div>
          </section>
        </main>
      )}

      {/* Clean Commercial Footer */}
      <footer className="border-t border-zinc-200 bg-white py-10 no-print">
        <div className="mx-auto max-w-7xl px-6 text-xs text-zinc-500 space-y-5">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div>
              <span className="font-semibold text-zinc-900">{storeName}</span> · Managed by AMINA MALIK ·{' '}
              {config.support_email || 'concierge@maisonapex.com'}
            </div>
            <div className="flex flex-wrap items-center gap-5">
              {config.social_instagram && (
                <a
                  href={config.social_instagram}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:text-zinc-900"
                >
                  Instagram
                </a>
              )}
              {config.social_pinterest && (
                <a
                  href={config.social_pinterest}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:text-zinc-900"
                >
                  Pinterest
                </a>
              )}
              <button
                type="button"
                onClick={() => {
                  setPortalTab('track');
                  setView('portal');
                }}
                className="hover:text-zinc-900"
              >
                Order Lookup
              </button>
              <button
                type="button"
                onClick={() => {
                  setPortalTab('support');
                  setView('portal');
                }}
                className="hover:text-zinc-900"
              >
                Customer Support
              </button>
              <button
                type="button"
                onClick={() => setView('admin')}
                className="font-medium text-zinc-800 underline underline-offset-4 hover:text-zinc-950"
              >
                Administrator Portal
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5 border-t border-zinc-100 pt-4 text-zinc-500">
            <button type="button" onClick={() => setPolicyTab('privacy')} className="hover:text-zinc-900">
              Privacy Policy
            </button>
            <button type="button" onClick={() => setPolicyTab('terms')} className="hover:text-zinc-900">
              Terms &amp; Conditions
            </button>
            <button type="button" onClick={() => setPolicyTab('shipping')} className="hover:text-zinc-900">
              Shipping &amp; Lead Times
            </button>
            <button type="button" onClick={() => setPolicyTab('returns')} className="hover:text-zinc-900">
              Returns &amp; Refunds
            </button>
          </div>
        </div>
      </footer>

      <ProductDetailModal
        product={selectedProduct}
        relatedProducts={relatedProducts}
        onSelectProduct={(rel) => setSelectedProduct(rel)}
        onClose={() => setSelectedProduct(null)}
        onAddToCart={handleAddToCart}
      />

      <LegalPolicyModal
        openTab={policyTab}
        storeName={storeName}
        supportEmail={config.support_email || 'concierge@maisonapex.com'}
        deliveryFeeFormatted={formatCurrency(Number(config.delivery_fee_cents ?? '1200'))}
        freeThresholdFormatted={formatCurrency(Number(config.free_shipping_threshold_cents ?? '15000'))}
        onSelectTab={setPolicyTab}
        onClose={() => setPolicyTab(null)}
      />

      <CartDrawer
        open={cartOpen}
        cart={cart}
        gatewayConfigured={gatewayConfigured}
        customerUser={customerUser}
        onClose={() => setCartOpen(false)}
        onUpdateQty={handleUpdateCartQty}
        onRemoveItem={handleRemoveCartItem}
        onCheckoutSuccess={() => {
          void loadCart();
          void loadStorefront();
        }}
      />
    </div>
  );
}
