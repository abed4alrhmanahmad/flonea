/**
 * Order and activity rows → the frontend's order / activity shapes (frontend/src/store/schema.js).
 */
const num = (v) => (v === null || v === undefined ? 0 : Number(v))
const byPosition = (a, b) => (a.position ?? 0) - (b.position ?? 0)

export function mapOrder(row) {
  const items = [...(row.order_items ?? [])].sort(byPosition)
  const history = [...(row.order_status_history ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at) || Number(a.id) - Number(b.id))
  return {
    id: row.id,
    number: row.order_number,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    status: row.status,
    sample: false,
    customer: { email: row.customer_email, phone: row.customer_phone, firstName: row.customer_first_name, lastName: row.customer_last_name },
    shippingAddress: { address: row.shipping_address, apartment: row.shipping_apartment ?? '', city: row.shipping_city, postalCode: row.shipping_postal_code ?? '', country: row.shipping_country },
    shippingMethod: { id: row.shipping_method_id ?? '', name: row.shipping_method_name, eta: row.shipping_method_eta ?? '', price: num(row.shipping_total) },
    payment: { methodId: row.payment_method_id, method: row.payment_method_name, status: row.payment_status },
    notes: row.notes ?? '',
    items: items.map((i) => ({
      type: i.line_type,
      productId: i.product_id ?? '',
      name: i.product_name,
      quantity: i.quantity,
      unitPrice: num(i.unit_price),
      total: num(i.line_total),
      options: i.options_label ?? '',
      imageKey: i.image_ref ?? '',
      // Build a Set lines list their components (as the demo checkout did); ready-made sets keep the
      // contents in the database for restocking but show as one product line.
      components:
        i.line_type === 'custom-set'
          ? [...(i.order_item_components ?? [])].sort(byPosition).map((c) => ({ role: c.role ?? '', roleLabel: c.role_label ?? '', productId: c.product_id ?? '', name: c.product_name, quantity: c.quantity, unitPrice: num(c.unit_price), details: c.details ?? '' }))
          : [],
    })),
    totals: { subtotal: num(row.subtotal), savings: num(row.savings), merchandise: num(row.merchandise_total), shipping: num(row.shipping_total), total: num(row.total), itemCount: row.item_count },
    history: history.map((h) => ({ at: new Date(h.created_at).toISOString(), status: h.status, note: h.note ?? '' })),
  }
}

export function mapActivity(row) {
  return {
    id: String(row.id),
    at: new Date(row.created_at).toISOString(),
    actor: row.actor_label ?? '',
    type: row.event_type,
    message: row.message,
    target: { kind: row.target_kind ?? '', id: row.target_id ?? '' },
  }
}
