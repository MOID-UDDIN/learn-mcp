import { useState } from "react";
import { useMcpApp } from "../shared/useMcpApp";

type GroupBy = "month" | "product" | "customer";

export interface SalesSummaryPayload {
  group_by: GroupBy;
  rows: Array<Record<string, unknown>>;
  count: number;
  date_from?: string;
  date_to?: string;
  total_revenue: string;
}

function getRowLabel(row: Record<string, unknown>, groupBy: GroupBy): string {
  if (groupBy === "month") return String(row.month ?? row.period ?? "Unknown");
  if (groupBy === "product") return String(row.product_name ?? row.name ?? row.product_id ?? "Unknown");
  return String(row.customer_name ?? row.name ?? row.customer_id ?? "Unknown");
}

function getRowRevenue(row: Record<string, unknown>): number {
  const val = Number(row.revenue ?? row.total_spent ?? 0);
  return Number.isFinite(val) ? val : 0;
}

function formatMoney(num: number): string {
  return `$${num.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function SalesChart() {
  const { data, setData, toolError, loading, callTool } = useMcpApp<SalesSummaryPayload>("StockroomSalesChart");
  const [viewMode, setViewMode] = useState<"chart" | "table">("chart");

  const activeGroup: GroupBy = data?.group_by ?? "month";

  async function switchGroup(groupBy: GroupBy) {
    const args: Record<string, unknown> = { group_by: groupBy, limit: 12 };
    if (data?.date_from) args.date_from = data.date_from;
    if (data?.date_to) args.date_to = data.date_to;
    const res = await callTool<SalesSummaryPayload>("get_sales_summary", args);
    if (res.data) {
      setData(res.data);
    }
  }

  const rows = data?.rows ?? [];
  const maxRevenue = rows.reduce((m, r) => Math.max(m, getRowRevenue(r)), 0) || 1;
  const rowHeight = 32;
  const svgHeight = Math.max(rows.length * rowHeight + 16, 80);

  return (
    <main className="sr-widget" aria-label="Sales Summary">
      <header className="sr-header">
        <div>
          <h1 className="sr-title">Sales Summary</h1>
          <p className="sr-subtitle" aria-live="polite">
            {loading
              ? "Updating summary…"
              : data
                ? `Total revenue: ${formatMoney(Number(data.total_revenue) || 0)} across ${data.count} ${activeGroup}${data.count === 1 ? "" : "s"}`
                : "Waiting for sales summary…"}
          </p>
        </div>
        <div className="sr-controls" role="group" aria-label="Group sales by">
          {(["month", "product", "customer"] as const).map((g) => (
            <button
              key={g}
              type="button"
              className={`sr-btn ${activeGroup === g ? "sr-btn-active" : ""}`}
              disabled={loading || !data}
              aria-pressed={activeGroup === g}
              onClick={() => switchGroup(g)}
            >
              {g[0].toUpperCase() + g.slice(1)}
            </button>
          ))}
          <button
            type="button"
            className="sr-btn"
            disabled={!data}
            onClick={() => setViewMode((v) => (v === "chart" ? "table" : "chart"))}
          >
            {viewMode === "chart" ? "Table view" : "Chart view"}
          </button>
        </div>
      </header>

      {toolError && (
        <div className="sr-banner sr-banner-error" role="alert">
          {toolError}
        </div>
      )}

      {!data && !toolError && (
        <div className="sr-empty" aria-live="polite">
          Loading sales chart…
        </div>
      )}

      {data && rows.length === 0 && (
        <div className="sr-empty">No sales data found for the selected period.</div>
      )}

      {data && rows.length > 0 && viewMode === "chart" && (
        <div style={{ border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: "10px 12px" }}>
          <svg
            width="100%"
            height={svgHeight}
            viewBox={`0 0 600 ${svgHeight}`}
            role="img"
            aria-label={`Sales revenue by ${activeGroup}`}
          >
            <title>{`Sales revenue by ${activeGroup}`}</title>
            {rows.map((row, idx) => {
              const label = getRowLabel(row, activeGroup);
              const rev = getRowRevenue(row);
              const barWidth = Math.max((rev / maxRevenue) * 290, 2);
              const y = idx * rowHeight + 8;
              const shortLabel = label.length > 24 ? `${label.slice(0, 22)}…` : label;
              return (
                <g key={`${label}-${idx}`} transform={`translate(0, ${y})`}>
                  <text
                    x="0"
                    y="16"
                    fontSize="12"
                    fill="currentColor"
                    style={{ fontFamily: "inherit" }}
                  >
                    {shortLabel}
                  </text>
                  <rect
                    x="185"
                    y="4"
                    width="290"
                    height="16"
                    rx="4"
                    fill="var(--bar-track)"
                  />
                  <rect
                    x="185"
                    y="4"
                    width={barWidth}
                    height="16"
                    rx="4"
                    fill="var(--bar-fill)"
                  />
                  <text
                    x="595"
                    y="16"
                    fontSize="12"
                    textAnchor="end"
                    fill="currentColor"
                    style={{ fontVariantNumeric: "tabular-nums", fontFamily: "inherit" }}
                  >
                    {formatMoney(rev)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}

      {data && rows.length > 0 && viewMode === "table" && (
        <div className="sr-table-wrap">
          <table className="sr-table">
            <thead>
              <tr>
                <th scope="col">{activeGroup[0].toUpperCase() + activeGroup.slice(1)}</th>
                <th scope="col" className="sr-num">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, idx) => (
                <tr key={`${getRowLabel(row, activeGroup)}-${idx}`}>
                  <td>{getRowLabel(row, activeGroup)}</td>
                  <td className="sr-num">{formatMoney(getRowRevenue(row))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && (data.date_from || data.date_to) && (
        <footer className="sr-footer">
          <span>
            Range: {data.date_from ?? "start"} to {data.date_to ?? "present"}
          </span>
        </footer>
      )}
    </main>
  );
}
