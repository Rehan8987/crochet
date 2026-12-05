export interface Category {
  id: number;
  name: string;
  slug: string;
  description: string;
  display_order?: number;
  product_count?: number;
}

export interface ProductDesign {
  id: number;
  name: string;
  code: string;
  description: string;
  file_url: string;
  product_count?: number;
  created_at?: string;
}

export type AvailabilityType = 'ready_made' | 'made_to_order' | 'customizable';

export interface Product {
  id: number;
  sku: string;
  name: string;
  slug: string;
  description: string;
  category_id: number | null;
  design_id: number | null;
  category_name?: string | null;
  design_name?: string | null;
  price_cents: number;
  compare_at_price_cents: number | null;
  discount_percent: number;
  stock_qty: number;
  reserved_qty?: number;
  sold_qty?: number;
  restocked_qty?: number;
  damaged_qty?: number;
  low_stock_threshold?: number;
  is_available: number;
  is_published: number;
  is_featured: number;
  display_order: number;
  image_url: string;
  variants_json: string;
  materials?: string;
  dimensions?: string;
  colors_json?: string;
  sizes_json?: string;
  care_instructions?: string;
  availability_type?: AvailabilityType;
  preparation_time?: string;
  gallery_json?: string;
}

export interface CartItem {
  id: number;
  product_id: number;
  variant_label: string;
  quantity: number;
  name: string;
  sku: string;
  price_cents: number;
  image_url: string;
  stock_qty: number;
  is_available: number;
  is_published: number;
  availability_type?: AvailabilityType;
}

export interface CartState {
  cartId: string;
  items: CartItem[];
  itemCount: number;
  subtotalCents: number;
  deliveryCents: number;
  totalCents: number;
}

export interface OrderItem {
  id: number;
  order_id: number;
  product_id: number | null;
  product_name: string;
  product_sku: string;
  variant_label: string;
  quantity: number;
  unit_price_cents: number;
  discount_cents: number;
  tax_cents: number;
  line_total_cents: number;
}

export interface Order {
  id: number;
  order_ref: string;
  customer_name: string;
  customer_phone: string;
  customer_email: string;
  delivery_address: string;
  city: string;
  notes: string;
  subtotal_cents: number;
  delivery_cents: number;
  discount_cents: number;
  total_cents: number;
  payment_method: 'cod' | 'card';
  payment_status: 'pending' | 'paid' | 'failed' | 'refunded';
  order_status: string;
  fulfillment_status: string;
  is_archived: number;
  archived_at: string;
  created_at: string;
  updated_at: string;
  items?: OrderItem[];
  payment?: Payment | null;
}

export interface Payment {
  id: number;
  payment_ref: string;
  order_id: number;
  order_ref: string;
  method: 'cod' | 'card';
  provider: string;
  provider_tx_id: string;
  amount_cents: number;
  status: 'pending' | 'paid' | 'failed' | 'refunded';
  reconciliation_status: string;
  verified_by?: string;
  verified_at?: string;
  customer_name?: string;
  customer_phone?: string;
  order_status?: string;
  created_at: string;
}

export interface TicketMessage {
  id: number;
  ticket_id: number;
  sender_role: 'customer' | 'admin';
  sender_name: string;
  message: string;
  created_at: string;
}

export interface Ticket {
  id: number;
  ticket_ref: string;
  type: 'support' | 'complaint';
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  order_ref: string;
  category: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  subject: string;
  description: string;
  attachment_url: string;
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  resolution_notes: string;
  resolved_at: string;
  created_at: string;
  messages?: TicketMessage[];
}

export interface CustomerUser {
  id: number;
  name: string;
  email: string;
  phone: string;
  role: 'customer';
  defaultAddress?: string;
  defaultCity?: string;
}

export interface AdminUser {
  name: 'AMINA MALIK';
  email?: string;
  role: 'admin';
  mustChangePassword: boolean;
}
