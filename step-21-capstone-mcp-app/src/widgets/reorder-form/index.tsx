import React, { useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { PurchaseOrderCardData, ReorderFormData } from "../../contracts/widgets";
import { extractConfirmationToken } from "../shared/confirmation";
import { useMcpApp } from "../shared/useMcpApp";

function formatMoney(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

interface DraftSavedResult {
  draft: {
    draftId: string;
    supplierId: string;
    items: Array<{ product_id: string; quantity: number }>;
  };
}

function ReorderFormApp() {
  const {
    data: toolResult,
    toolError,
    setToolError,
    loading,
    callTool,
    updateModelContext,
    connected,
  } = useMcpApp<ReorderFormData>("StockroomReorderForm");

  const [supplierId, setSupplierId] = useState("");
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState(10);
  const [notes, setNotes] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [statusKind, setStatusKind] = useState<"ok" | "error">("ok");
  const [createdOrder, setCreatedOrder] = useState<PurchaseOrderCardData | null>(null);
  const [approval, setApproval] = useState<{ token: string; order: string } | null>(null);
  const [approvalText, setApprovalText] = useState("");

  useEffect(() => {
    if (!toolResult) return;
    if (!supplierId) {
      setSupplierId(
        toolResult.prefillSupplierId ?? toolResult.suppliers[0]?.supplier_id ?? "",
      );
    }
    if (!productId) {
      const firstPrefill = toolResult.prefillItems?.[0];
      if (firstPrefill) {
        setProductId(firstPrefill.product_id);
        setQuantity(firstPrefill.quantity);
      } else {
        const low = toolResult.products.find((p) => p.is_low_stock) ?? toolResult.products[0];
        if (low) {
          setProductId(low.product_id);
          setQuantity(Math.max(1, low.reorder_point * 2 - low.stock_on_hand));
        }
      }
    }
  }, [toolResult, supplierId, productId]);

  const selectedProduct = toolResult?.products.find((p) => p.product_id === productId);
  const estTotal = selectedProduct ? selectedProduct.unit_cost_cents * quantity : 0;

  function banner(text: string, kind: "ok" | "error") {
    setStatus(text);
    setStatusKind(kind);
  }

  async function handleSaveDraft() {
    if (!supplierId || !productId || quantity <= 0) return;
    setStatus(null);
    setToolError(null);
    const res = await callTool<DraftSavedResult>(
      "add_to_po_draft",
      {
        supplier_id: supplierId,
        notes,
        items: [{ product_id: productId, quantity }],
      },
      false,
    );
    if (res.error) {
      banner(res.error, "error");
      return;
    }
    banner(
      `Saved to your multi-turn PO draft (${res.data?.draft.items.length ?? 1} item(s) so far). Say "view my PO draft" any time to resume it.`,
      "ok",
    );
    await updateModelContext(
      `The clerk saved ${quantity} × ${selectedProduct?.sku ?? productId} to their persistent PO draft for supplier ${supplierId}.`,
    );
  }

  async function handleSubmitOrder(e: FormEvent) {
    e.preventDefault();
    if (!supplierId || !productId || quantity <= 0) return;
    setStatus(null);
    setToolError(null);

    const order = {
      supplier_id: supplierId,
      notes,
      items: [{ product_id: productId, quantity }],
    };
    const orderKey = JSON.stringify(order);
    const pending = approval?.order === orderKey ? approval : null;
    if (pending && approvalText !== "ORDER") {
      banner("Type ORDER to confirm the purchase order.", "error");
      return;
    }

    const res = await callTool<PurchaseOrderCardData>(
      "create_purchase_order",
      {
        ...order,
        confirmation_mode: "two_call",
        ...(pending ? { confirmation: approvalText, confirmation_token: pending.token } : {}),
      },
      false,
    );

    const token = pending ? undefined : extractConfirmationToken(res.error);
    setApproval(token ? { token, order: orderKey } : null);
    setApprovalText("");

    if (res.error && !token) {
      banner(
        pending
          ? "The purchase order could not be confirmed. Check supplier and product before trying again."
          : res.error,
        "error",
      );
      return;
    }

    if (res.data) {
      setCreatedOrder(res.data);
      setApproval(null);
      await updateModelContext(
        `The clerk submitted purchase order ${res.data.po_id} to ${res.data.supplier_name} for ${formatMoney(res.data.total_cents)}. Ask whether to show the purchase-order card.`,
      );
    }
  }

  if (!toolResult) {
    return (
      <div className="sr-card">
        <p className="sr-muted" aria-live="polite">
          {toolError ?? "Waiting for the reorder form data…"}
        </p>
      </div>
    );
  }

  if (createdOrder) {
    return (
      <div className="sr-card">
        <h2 className="sr-title">Purchase Order {createdOrder.po_id}</h2>
        <p className="sr-muted">
          Submitted to <strong>{createdOrder.supplier_name}</strong> · Total{" "}
          {formatMoney(createdOrder.total_cents)} · Status {createdOrder.status.toUpperCase()}
        </p>
        <table className="sr-table">
          <thead>
            <tr>
              <th>SKU</th>
              <th>Product</th>
              <th className="num">Qty</th>
              <th className="num">Unit Cost</th>
              <th className="num">Line Total</th>
            </tr>
          </thead>
          <tbody>
            {createdOrder.items.map((item) => (
              <tr key={item.product_id}>
                <td><code>{item.sku}</code></td>
                <td>{item.product_name}</td>
                <td className="num">{item.quantity}</td>
                <td className="num">{formatMoney(item.unit_cost_cents)}</td>
                <td className="num">{formatMoney(item.line_total_cents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="sr-actions" style={{ marginTop: "12px" }}>
          <button
            type="button"
            className="sr-btn"
            onClick={() => setCreatedOrder(null)}
          >
            Build another order
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="sr-card" onSubmit={(e) => void handleSubmitOrder(e)} noValidate>
      <h2 className="sr-title">Reorder &amp; Purchase Order</h2>
      <p className="sr-muted">Build a draft across messages or submit a purchase order directly.</p>

      <div className="sr-field">
        <label className="sr-label" htmlFor="reorder-supplier">Supplier</label>
        <select
          id="reorder-supplier"
          className="sr-input"
          value={supplierId}
          disabled={loading}
          onChange={(e) => setSupplierId(e.target.value)}
        >
          {toolResult.suppliers.map((s) => (
            <option key={s.supplier_id} value={s.supplier_id}>
              {s.name} ({s.lead_time_days}d lead · {s.payment_terms})
            </option>
          ))}
        </select>
      </div>

      <div className="sr-field">
        <label className="sr-label" htmlFor="reorder-product">Product</label>
        <select
          id="reorder-product"
          className="sr-input"
          value={productId}
          disabled={loading}
          onChange={(e) => setProductId(e.target.value)}
        >
          {toolResult.products.map((p) => (
            <option key={p.product_id} value={p.product_id}>
              {p.sku} — {p.name} (On hand: {p.stock_on_hand}/{p.reorder_point})
            </option>
          ))}
        </select>
      </div>

      <div className="sr-row">
        <div className="sr-field">
          <label className="sr-label" htmlFor="reorder-quantity">Quantity</label>
          <input
            id="reorder-quantity"
            type="number"
            min={1}
            className="sr-input"
            value={quantity}
            disabled={loading}
            onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
          />
        </div>
        <div className="sr-field">
          <label className="sr-label">Estimated Total</label>
          <div className="sr-stat-val">{formatMoney(estTotal)}</div>
        </div>
      </div>

      <div className="sr-field">
        <label className="sr-label" htmlFor="reorder-notes">Notes</label>
        <input
          id="reorder-notes"
          type="text"
          className="sr-input"
          placeholder="Delivery instructions or reference…"
          value={notes}
          disabled={loading}
          onChange={(e) => setNotes(e.target.value)}
        />
      </div>

      {toolError && <p className="sr-banner" role="alert">{toolError}</p>}
      {status && (
        <p className="sr-banner" role="status" style={statusKind === "error" ? { background: "#fee2e2", color: "#991b1b" } : undefined}>
          {status}
        </p>
      )}

      <div className="sr-actions">
        <button
          type="button"
          className="sr-btn"
          disabled={!connected || loading}
          onClick={() => void handleSaveDraft()}
        >
          Save to Draft
        </button>
        <button
          type="submit"
          className="sr-btn sr-btn-primary"
          disabled={!connected || loading}
        >
          {loading ? "Working…" : approval ? "Confirm Purchase Order" : "Submit Purchase Order"}
        </button>
      </div>

      {approval && (
        <div className="sr-field" style={{ marginTop: "10px" }}>
          <label className="sr-label" htmlFor="reorder-confirm">Type ORDER to confirm this purchase order</label>
          <input
            id="reorder-confirm"
            type="text"
            className="sr-input"
            value={approvalText}
            maxLength={6}
            autoComplete="off"
            onChange={(e) => setApprovalText(e.target.value)}
          />
        </div>
      )}
    </form>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ReorderFormApp />
  </React.StrictMode>,
);
