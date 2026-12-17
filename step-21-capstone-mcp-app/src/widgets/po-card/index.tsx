import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import type { PurchaseOrderCardData } from "../../contracts/widgets";
import { extractConfirmationToken } from "../shared/confirmation";
import { useMcpApp } from "../shared/useMcpApp";

function formatMoney(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function PoCardApp() {
  const {
    data: toolResult,
    setData,
    toolError,
    loading,
    callTool,
    updateModelContext,
    connected,
  } = useMcpApp<PurchaseOrderCardData>("StockroomPoCard");

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [messageKind, setMessageKind] = useState<"ok" | "error">("ok");
  const [approval, setApproval] = useState<{ token: string; poId: string } | null>(null);
  const [approvalText, setApprovalText] = useState("");

  function banner(text: string, kind: "ok" | "error") {
    setMessage(text);
    setMessageKind(kind);
  }

  async function reloadCard(poId: string) {
    const res = await callTool<PurchaseOrderCardData>("get_purchase_order", { po_id: poId }, false);
    if (res.data) setData(res.data);
    return res;
  }

  async function runReceive() {
    if (!toolResult) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await callTool<PurchaseOrderCardData>(
        "receive_purchase_order",
        { po_id: toolResult.po_id },
        false,
      );
      if (res.error) {
        banner(res.error, "error");
        return;
      }
      banner(
        `Order ${toolResult.po_id} marked received and stock levels updated for ${res.data?.items.length ?? toolResult.items.length} SKU(s).`,
        "ok",
      );
      await reloadCard(toolResult.po_id);
      await updateModelContext(
        `The manager received purchase order ${toolResult.po_id}; stock levels were updated for its line items.`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function runCancel() {
    if (!toolResult) return;
    setBusy(true);
    setMessage(null);
    try {
      const poId = toolResult.po_id;
      if (approval && approvalText !== "CANCEL") {
        banner("Type CANCEL to confirm cancelling this order.", "error");
        return;
      }
      const res = await callTool<PurchaseOrderCardData>(
        "cancel_purchase_order",
        {
          po_id: poId,
          confirmation_mode: "two_call",
          ...(approval ? { confirmation: approvalText, confirmation_token: approval.token } : {}),
        },
        false,
      );

      const token = approval ? undefined : extractConfirmationToken(res.error);
      setApproval(token ? { token, poId } : null);
      setApprovalText("");

      if (res.error && !token) {
        banner(res.error, "error");
        return;
      }
      banner(`Order ${poId} cancelled.`, "ok");
      await reloadCard(poId);
      await updateModelContext(`The manager cancelled purchase order ${poId}.`);
    } finally {
      setBusy(false);
    }
  }

  if (!toolResult) {
    return (
      <div className="sr-card">
        <p className="sr-muted" aria-live="polite">
          {toolError ?? "Waiting for purchase-order details…"}
        </p>
      </div>
    );
  }

  return (
    <div className="sr-card">
      <div className="sr-header">
        <div>
          <h2 className="sr-title">Purchase Order {toolResult.po_id}</h2>
          <p className="sr-muted">
            Supplier: <strong>{toolResult.supplier_name}</strong> · Created{" "}
            {new Date(toolResult.created_at).toLocaleDateString()}
          </p>
        </div>
        <span className={`sr-badge sr-status-${toolResult.status}`}>
          {toolResult.status.toUpperCase()}
        </span>
      </div>

      {toolResult.notes && <p className="sr-note">Notes: {toolResult.notes}</p>}
      {(toolError || message) && (
        <p
          className="sr-banner"
          role="status"
          style={messageKind === "error" ? { background: "#fee2e2", color: "#991b1b" } : undefined}
        >
          {message ?? toolError}
        </p>
      )}

      <div className="sr-table-wrap">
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
            {toolResult.items.map((item) => (
              <tr key={item.product_id}>
                <td><code>{item.sku}</code></td>
                <td>{item.product_name}</td>
                <td className="num">{item.quantity}</td>
                <td className="num">{formatMoney(item.unit_cost_cents)}</td>
                <td className="num">{formatMoney(item.line_total_cents)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={4} className="num"><strong>Total</strong></td>
              <td className="num"><strong>{formatMoney(toolResult.total_cents)}</strong></td>
            </tr>
          </tfoot>
        </table>
      </div>

      {toolResult.status === "submitted" && (
        <div className="sr-actions" style={{ marginTop: "12px" }}>
          <button
            type="button"
            className="sr-btn sr-btn-primary"
            disabled={!connected || loading || busy}
            onClick={() => void runReceive()}
          >
            {busy ? "Working…" : "Mark Received"}
          </button>
          <button
            type="button"
            className="sr-btn"
            disabled={!connected || loading || busy}
            onClick={() => void runCancel()}
          >
            Cancel Order
          </button>
        </div>
      )}

      {approval && (
        <div className="sr-field" style={{ marginTop: "10px" }}>
          <label className="sr-label" htmlFor="po-cancel-confirm">Type CANCEL to confirm cancelling order {toolResult.po_id}</label>
          <input
            id="po-cancel-confirm"
            type="text"
            className="sr-input"
            value={approvalText}
            maxLength={8}
            autoComplete="off"
            onChange={(e) => setApprovalText(e.target.value)}
          />
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <PoCardApp />
  </React.StrictMode>,
);
