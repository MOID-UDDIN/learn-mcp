import React, { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { StockTableData } from "../../contracts/widgets";
import { useMcpApp } from "../shared/useMcpApp";

function formatMoney(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function StockTableApp() {
  // The shared hook takes a widget name string and exposes `data` (the last
  // tool result payload) plus a resolving callTool — it never throws.
  const {
    data: toolResult,
    setData,
    toolError,
    loading,
    callTool,
    updateModelContext,
    connected,
  } = useMcpApp<StockTableData>("StockroomStockTable");

  const [query, setQuery] = useState("");
  const [onlyLow, setOnlyLow] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const rows = useMemo(() => {
    const list = toolResult?.products ?? [];
    return list.filter((p) => {
      if (onlyLow && !p.is_low_stock) return false;
      if (query.trim()) {
        const q = query.toLowerCase();
        return (
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [toolResult, query, onlyLow]);

  async function refreshStock(lowStockOnly: boolean) {
    const res = await callTool<StockTableData>("list_stock", { low_stock_only: lowStockOnly });
    if (res.data) setData(res.data);
  }

  async function quickAdjust(productId: string, delta: number) {
    setBusyId(productId);
    setMessage(null);
    try {
      const res = await callTool("adjust_stock", {
        product_id: productId,
        delta,
        reason: "adjustment",
      }, false);
      if (res.error) {
        setMessage(res.error);
      } else {
        setMessage(`Recorded a stock adjustment of ${delta > 0 ? `+${delta}` : delta}.`);
        await refreshStock(onlyLow);
      }
    } finally {
      setBusyId(null);
    }
  }

  if (!toolResult) {
    return (
      <div className="sr-card">
        <p className="sr-muted" aria-live="polite">
          {toolError ?? "Waiting for stock data from the stock check…"}
        </p>
      </div>
    );
  }

  return (
    <div className="sr-card">
      <div className="sr-header">
        <div>
          <h2 className="sr-title">Stockroom Inventory</h2>
          <p className="sr-muted">
            {toolResult.totalCount} SKU(s) · {toolResult.lowStockCount} low stock
          </p>
        </div>
        <div className="sr-controls">
          <input
            type="search"
            className="sr-input"
            placeholder="Filter SKU, name, category…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <label className="sr-checkbox">
            <input
              type="checkbox"
              checked={onlyLow}
              onChange={(e) => {
                setOnlyLow(e.target.checked);
                void refreshStock(e.target.checked);
              }}
            />
            Low stock only
          </label>
          <button
            type="button"
            className="sr-btn-sm"
            disabled={!connected || loading || busyId !== null}
            onClick={() => void refreshStock(onlyLow)}
          >
            Refresh
          </button>
        </div>
      </div>

      {(toolError || message) && (
        <p className="sr-banner" role="status">{message ?? toolError}</p>
      )}

      <div className="sr-table-wrap">
        <table className="sr-table">
          <thead>
            <tr>
              <th>SKU</th>
              <th>Product</th>
              <th>Category</th>
              <th className="num">On Hand</th>
              <th className="num">Reorder Pt</th>
              <th className="num">Unit Cost</th>
              <th>Supplier</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.product_id} className={p.is_low_stock ? "sr-row-alert" : ""}>
                <td><code>{p.sku}</code></td>
                <td>
                  <strong>{p.name}</strong>
                  {p.is_low_stock && <span className="sr-badge sr-badge-warn">Low</span>}
                </td>
                <td>{p.category}</td>
                <td className="num">{p.stock_on_hand}</td>
                <td className="num">{p.reorder_point}</td>
                <td className="num">{formatMoney(p.unit_cost_cents)}</td>
                <td>{p.preferred_supplier_name ?? "—"}</td>
                <td className="sr-actions">
                  <button
                    type="button"
                    className="sr-btn-sm"
                    disabled={!connected || loading || busyId !== null || p.stock_on_hand <= 0}
                    onClick={() => void quickAdjust(p.product_id, -1)}
                  >
                    -1
                  </button>
                  <button
                    type="button"
                    className="sr-btn-sm"
                    disabled={!connected || loading || busyId !== null}
                    onClick={() => void quickAdjust(p.product_id, 1)}
                  >
                    +1
                  </button>
                  {p.is_low_stock && (
                    <button
                      type="button"
                      className="sr-btn-sm sr-btn-primary"
                      disabled={!connected}
                      onClick={() =>
                        void updateModelContext(
                          `Please open the reorder form for ${p.name} (${p.sku}), which is low at ${p.stock_on_hand} on hand against a reorder point of ${p.reorder_point}.`,
                        )
                      }
                    >
                      Reorder
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={8} className="sr-muted">No matching products found.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <StockTableApp />
  </React.StrictMode>,
);
