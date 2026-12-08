import { useState } from "react";
import { useMcpApp } from "../shared/useMcpApp";

export interface OrderRow {
  order_id: string;
  customer_id: string;
  customer_name: string;
  order_date: string;
  item_count: number;
  order_total: string;
}

export interface ListOrdersPayload {
  orders: OrderRow[];
  count: number;
  has_more: boolean;
  next_cursor?: string;
  filters_applied?: Record<string, unknown>;
}

function formatMoney(value: string): string {
  const num = Number(value);
  return Number.isFinite(num)
    ? `$${num.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : value;
}

export function OrdersTable() {
  const { data, setData, toolError, loading, callTool } = useMcpApp<ListOrdersPayload>("StockroomOrdersTable");
  const [cursorStack, setCursorStack] = useState<Array<string | undefined>>([]);
  const [currentCursor, setCurrentCursor] = useState<string | undefined>(undefined);

  const filters = data?.filters_applied ?? {};

  async function fetchPage(nextCursor: string | undefined, nextStack: Array<string | undefined>) {
    const args: Record<string, unknown> = { ...filters };
    if (nextCursor) args.cursor = nextCursor;
    const res = await callTool<ListOrdersPayload>("list_orders", args);
    if (res.data) {
      setCursorStack(nextStack);
      setCurrentCursor(nextCursor);
      setData(res.data);
    }
  }

  const filterChips = Object.entries(filters).filter(([, v]) => v !== undefined && v !== null && v !== "");

  return (
    <main className="sr-widget" aria-label="Sales Orders">
      <header className="sr-header">
        <div>
          <h1 className="sr-title">Sales Orders</h1>
          <p className="sr-subtitle" aria-live="polite">
            {loading
              ? "Loading orders…"
              : data
                ? `Showing ${data.count} order${data.count === 1 ? "" : "s"}${data.has_more ? " (more available)" : ""}`
                : "Waiting for order data…"}
          </p>
        </div>
        <div className="sr-controls">
          {filterChips.map(([k, v]) => (
            <span key={k} className="sr-chip">
              {k}: {String(v)}
            </span>
          ))}
          <button
            type="button"
            className="sr-btn"
            disabled={loading || !data}
            onClick={() => fetchPage(currentCursor, cursorStack)}
          >
            Refresh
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
          Loading orders table…
        </div>
      )}

      {data && data.orders.length === 0 && (
        <div className="sr-empty">No orders found for the current filters.</div>
      )}

      {data && data.orders.length > 0 && (
        <div className="sr-table-wrap">
          <table className="sr-table">
            <thead>
              <tr>
                <th scope="col">Order ID</th>
                <th scope="col">Customer</th>
                <th scope="col">Date</th>
                <th scope="col" className="sr-num">Items</th>
                <th scope="col" className="sr-num">Total</th>
              </tr>
            </thead>
            <tbody>
              {data.orders.map((order) => (
                <tr key={order.order_id}>
                  <td>{order.order_id}</td>
                  <td>{order.customer_name}</td>
                  <td>{order.order_date}</td>
                  <td className="sr-num">{order.item_count}</td>
                  <td className="sr-num">{formatMoney(order.order_total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && (
        <footer className="sr-footer">
          <span>Page {cursorStack.length + 1}</span>
          <div className="sr-controls">
            <button
              type="button"
              className="sr-btn"
              disabled={loading || cursorStack.length === 0}
              onClick={() => {
                const prevCursor = cursorStack[cursorStack.length - 1];
                fetchPage(prevCursor, cursorStack.slice(0, -1));
              }}
            >
              Previous
            </button>
            <button
              type="button"
              className="sr-btn sr-btn-primary"
              disabled={loading || !data.has_more || !data.next_cursor}
              onClick={() => fetchPage(data.next_cursor, [...cursorStack, currentCursor])}
            >
              Next page
            </button>
          </div>
        </footer>
      )}
    </main>
  );
}
