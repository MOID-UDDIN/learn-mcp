import { useEffect, useState, type FormEvent } from "react";
import { useMcpApp } from "../shared/useMcpApp";
import { extractOrderConfirmationToken } from "./confirmation";

export interface FormCustomer {
  customer_id: string;
  name: string;
}

export interface FormProduct {
  product_id: string;
  name: string;
  current_price: string;
}

export interface ShowOrderFormPayload {
  default_date: string;
  customers: FormCustomer[];
  products: FormProduct[];
}

export interface CreateOrderResult {
  order_id: string;
  customer_id: string;
  order_date: string;
  item_count: number;
  total: string;
  items: Array<{
    product_id: string;
    product_name: string;
    quantity: number;
    unit_price: string;
    line_total: string;
  }>;
}

interface LineItemDraft {
  product_id: string;
  quantity: number;
}

export function OrderForm() {
  const { data, toolError, setToolError, loading, callTool, updateModelContext } =
    useMcpApp<ShowOrderFormPayload>("StockroomOrderForm");

  const [customerId, setCustomerId] = useState("");
  const [orderDate, setOrderDate] = useState("");
  const [items, setItems] = useState<LineItemDraft[]>([{ product_id: "", quantity: 1 }]);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [createdOrder, setCreatedOrder] = useState<CreateOrderResult | null>(null);
  const [approval, setApproval] = useState<{ token: string; order: string } | null>(null);
  const [approvalText, setApprovalText] = useState("");

  useEffect(() => {
    if (!data) return;
    if (!orderDate && data.default_date) setOrderDate(data.default_date);
    if (!customerId && data.customers.length > 0) setCustomerId(data.customers[0].customer_id);
    if (items.length === 1 && !items[0].product_id && data.products.length > 0) {
      setItems([{ product_id: data.products[0].product_id, quantity: 1 }]);
    }
  }, [data, customerId, orderDate, items]);

  const productPriceMap = new Map((data?.products ?? []).map((p) => [p.product_id, Number(p.current_price) || 0]));
  const estimatedTotal = items.reduce((sum, item) => {
    const price = productPriceMap.get(item.product_id) ?? 0;
    return sum + price * (Number.isFinite(item.quantity) ? item.quantity : 0);
  }, 0);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setValidationError(null);
    setToolError(null);

    const trimmedCustomer = customerId.trim();
    if (!trimmedCustomer) {
      setValidationError("Please select or enter a customer ID.");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(orderDate)) {
      setValidationError("Order date must be in YYYY-MM-DD format.");
      return;
    }
    const validItems = items
      .map((i) => ({ product_id: i.product_id.trim(), quantity: Math.floor(Number(i.quantity)) }))
      .filter((i) => i.product_id.length > 0);
    if (validItems.length === 0) {
      setValidationError("Add at least one product line item.");
      return;
    }
    if (validItems.some((i) => !Number.isFinite(i.quantity) || i.quantity < 1 || i.quantity > 10000)) {
      setValidationError("Each item quantity must be between 1 and 10,000.");
      return;
    }

    const order = {
      customer_id: trimmedCustomer,
      order_date: orderDate,
      items: validItems,
    };
    const orderKey = JSON.stringify(order);
    const pending = approval?.order === orderKey ? approval : null;
    if (pending && approvalText !== "CREATE") {
      setValidationError("Type CREATE to confirm the order.");
      return;
    }
    const res = await callTool<CreateOrderResult>("create_order", {
      ...order,
      confirmation_mode: "two_call",
      ...(pending ? { confirmation: approvalText, confirmation_token: pending.token } : {}),
    }, false);

    const token = pending ? undefined : extractOrderConfirmationToken(res.error);
    setApproval(token ? { token, order: orderKey } : null);
    setApprovalText("");

    if (res.error && !token) {
      setToolError(pending
        ? "The order could not be confirmed. Check existing orders before trying again."
        : "The order could not be reviewed. Check the order details and try again.");
    }

    if (res.data) {
      setCreatedOrder(res.data);
      await updateModelContext(
        `User submitted order ${res.data.order_id} for customer ${res.data.customer_id} totaling $${res.data.total}.`,
      );
    }
  }

  function resetForm() {
    setCreatedOrder(null);
    setValidationError(null);
    setToolError(null);
    if (data?.products.length) {
      setItems([{ product_id: data.products[0].product_id, quantity: 1 }]);
    } else {
      setItems([{ product_id: "", quantity: 1 }]);
    }
  }

  return (
    <main className="sr-widget" aria-label="New Sales Order">
      <header className="sr-header">
        <div>
          <h1 className="sr-title">New Sales Order</h1>
          <p className="sr-subtitle">Select customer, date, and line items, then submit to create the order.</p>
        </div>
      </header>

      {(validationError || toolError) && (
        <div className="sr-banner sr-banner-error" role="alert">
          {validationError ?? toolError}
        </div>
      )}

      {createdOrder ? (
        <section className="sr-banner sr-banner-success" role="status" aria-live="polite">
          <p style={{ margin: "0 0 8px", fontWeight: 600 }}>
            Order {createdOrder.order_id} created — Total: ${createdOrder.total}
          </p>
          <ul style={{ margin: "0 0 10px", paddingLeft: "18px" }}>
            {createdOrder.items.map((item) => (
              <li key={item.product_id}>
                {item.product_name} × {item.quantity} @ ${item.unit_price} = ${item.line_total}
              </li>
            ))}
          </ul>
          <button type="button" className="sr-btn" onClick={resetForm}>
            Create another order
          </button>
        </section>
      ) : !data ? (
        <div className="sr-empty" aria-live="polite">
          Loading customers and products…
        </div>
      ) : data.customers.length === 0 || data.products.length === 0 ? (
        <div className="sr-empty">
          No customers or products found for your company. Seed catalog data before creating orders.
        </div>
      ) : (
        <form className="sr-form" onSubmit={handleSubmit} noValidate>
          <div className="sr-field-row">
            <div className="sr-field">
              <label className="sr-label" htmlFor="order-customer">
                Customer
              </label>
              <select
                id="order-customer"
                className="sr-select"
                value={customerId}
                disabled={loading}
                onChange={(e) => setCustomerId(e.target.value)}
              >
                {data.customers.map((c) => (
                  <option key={c.customer_id} value={c.customer_id}>
                    {c.name} ({c.customer_id})
                  </option>
                ))}
              </select>
            </div>
            <div className="sr-field">
              <label className="sr-label" htmlFor="order-date">
                Order Date
              </label>
              <input
                id="order-date"
                type="date"
                className="sr-input"
                value={orderDate}
                disabled={loading}
                onChange={(e) => setOrderDate(e.target.value)}
                required
              />
            </div>
          </div>

          <fieldset style={{ border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: "10px" }}>
            <legend className="sr-label" style={{ padding: "0 6px" }}>
              Line Items
            </legend>
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {items.map((item, idx) => (
                <div key={idx} className="sr-item-row">
                  <select
                    aria-label={`Product for line ${idx + 1}`}
                    className="sr-select"
                    value={item.product_id}
                    disabled={loading}
                    onChange={(e) => {
                      const next = [...items];
                      next[idx] = { ...next[idx], product_id: e.target.value };
                      setItems(next);
                    }}
                  >
                    {data.products.map((p) => (
                      <option key={p.product_id} value={p.product_id}>
                        {p.name} (${p.current_price})
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label={`Quantity for line ${idx + 1}`}
                    type="number"
                    min={1}
                    max={10000}
                    className="sr-input sr-num"
                    value={item.quantity}
                    disabled={loading}
                    onChange={(e) => {
                      const next = [...items];
                      next[idx] = { ...next[idx], quantity: Number(e.target.value) };
                      setItems(next);
                    }}
                  />
                  <button
                    type="button"
                    className="sr-btn"
                    disabled={loading || items.length <= 1}
                    aria-label={`Remove line ${idx + 1}`}
                    onClick={() => setItems(items.filter((_, i) => i !== idx))}
                  >
                    Remove
                  </button>
                </div>
              ))}
              <div>
                <button
                  type="button"
                  className="sr-btn"
                  disabled={loading || items.length >= 20}
                  onClick={() =>
                    setItems([
                      ...items,
                      { product_id: data.products[0]?.product_id ?? "", quantity: 1 },
                    ])
                  }
                >
                  + Add line item
                </button>
              </div>
            </div>
          </fieldset>

          <footer className="sr-footer">
            <span>Estimated total: ${estimatedTotal.toFixed(2)}</span>
            {approval && (
              <label>
                Type CREATE to confirm this order
                <input value={approvalText} onChange={(e) => setApprovalText(e.target.value)} maxLength={6} autoComplete="off" />
              </label>
            )}
            <button type="submit" className="sr-btn sr-btn-primary" disabled={loading}>
              {loading ? "Working…" : approval ? "Confirm Order" : "Review Order"}
            </button>
          </footer>
        </form>
      )}
    </main>
  );
}
