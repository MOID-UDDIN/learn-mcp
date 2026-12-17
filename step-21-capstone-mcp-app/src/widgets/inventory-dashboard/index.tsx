import React from "react";
import { createRoot } from "react-dom/client";
import type { InventoryDashboardData } from "../../contracts/widgets";
import { useMcpApp } from "../shared/useMcpApp";

function formatMoney(cents: number): string {
  return `$${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function InventoryDashboardApp() {
  const {
    data: toolResult,
    toolError,
    loading,
    updateModelContext,
    connected,
  } = useMcpApp<InventoryDashboardData>("StockroomInventoryDashboard");

  if (!toolResult) {
    return (
      <div className="sr-card">
        <p className="sr-muted" aria-live="polite">
          {toolError ?? "Waiting for inventory KPIs…"}
        </p>
      </div>
    );
  }

  const { kpis, lowStockItems, spendBySupplier, recentMovements } = toolResult;
  const maxSpend = Math.max(1, ...spendBySupplier.map((s) => s.total_cents));

  return (
    <div className="sr-card">
      <div className="sr-header">
        <div>
          <h2 className="sr-title">Stockroom Inventory KPIs</h2>
          <p className="sr-muted" aria-live="polite">
            {loading ? "Refreshing KPIs…" : "Live company stock health, open purchasing, and supplier spend"}
          </p>
        </div>
        <button
          type="button"
          className="sr-btn sr-btn-primary"
          disabled={!connected}
          onClick={() =>
            void updateModelContext(
              "Please run the weekly reorder review for the low-stock items shown on the dashboard.",
            )
          }
        >
          Run Reorder Review
        </button>
      </div>

      <div className="sr-kpi-grid">
        <div className="sr-kpi">
          <span className="sr-muted">Total SKUs</span>
          <strong>{kpis.totalSkus}</strong>
        </div>
        <div className="sr-kpi">
          <span className="sr-muted">Low Stock SKUs</span>
          <strong className={kpis.lowStockCount > 0 ? "sr-warn" : ""}>{kpis.lowStockCount}</strong>
        </div>
        <div className="sr-kpi">
          <span className="sr-muted">Stock Value</span>
          <strong>{formatMoney(kpis.totalStockValueCents)}</strong>
        </div>
        <div className="sr-kpi">
          <span className="sr-muted">Open POs ({kpis.openPoCount})</span>
          <strong>{formatMoney(kpis.openPoValueCents)}</strong>
        </div>
      </div>

      <div className="sr-grid-2">
        <div className="sr-panel">
          <h3>Low Stock Alerts</h3>
          {lowStockItems.length === 0 ? (
            <p className="sr-muted">All SKUs are above their reorder point.</p>
          ) : (
            <ul className="sr-list">
              {lowStockItems.map((item) => (
                <li key={item.product_id}>
                  <span><code>{item.sku}</code> {item.name}</span>
                  <span className="sr-warn">
                    {item.stock_on_hand} / {item.reorder_point} (need {item.deficit}+)
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="sr-panel">
          <h3>Spend by Supplier</h3>
          {spendBySupplier.length === 0 ? (
            <p className="sr-muted">No purchase orders recorded yet.</p>
          ) : (
            <div className="sr-bars">
              {spendBySupplier.map((s) => (
                <div key={s.supplier_id} className="sr-bar-row">
                  <div className="sr-bar-label">
                    <span>{s.supplier_name}</span>
                    <span>{formatMoney(s.total_cents)} ({s.po_count} PO)</span>
                  </div>
                  <div className="sr-bar-track">
                    <div
                      className="sr-bar-fill"
                      style={{ width: `${Math.round((s.total_cents / maxSpend) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="sr-panel" style={{ marginTop: "12px" }}>
        <h3>Recent Stock Movements</h3>
        {recentMovements.length === 0 ? (
          <p className="sr-muted">No recent movements.</p>
        ) : (
          <ul className="sr-list">
            {recentMovements.map((m) => (
              <li key={m.movement_id}>
                <span><code>{m.sku}</code> {m.product_name} ({m.reason})</span>
                <span>{m.delta > 0 ? `+${m.delta}` : m.delta}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <InventoryDashboardApp />
  </React.StrictMode>,
);
