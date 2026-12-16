import { createRoot } from "react-dom/client";
import { useMcpApp } from "../shared/useMcpApp";

export interface MyPlanPayload {
  organization_id: string;
  plan_id: "free" | "pro" | "team";
  plan_name: string;
  status: string;
  price_monthly_usd: number;
  month: string;
  reset_at: string;
  usage: {
    tool_calls: number;
    tool_calls_limit: number;
    reports: number;
    reports_limit: number;
    imports: number;
    imports_limit: number;
  };
  upgrade_url: string | null;
  listing_mode: "standard" | "chatgpt_directory";
}

function pct(used: number, limit: number): number {
  if (limit <= 0) return 100;
  return Math.min(100, Math.round((used / limit) * 100));
}

function MyPlanWidget() {
  const { app, data, connected, toolError } = useMcpApp<MyPlanPayload>("Stockroom Plan");

  const openExternal = async (url: string) => {
    try {
      await app.current?.openLink({ url });
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  if (toolError) {
    return (
      <main className="widget">
        <h2>Company Plan &amp; Usage</h2>
        <p role="alert">{toolError}</p>
      </main>
    );
  }

  if (!data) {
    return (
      <main className="widget">
        <h2>Company Plan &amp; Usage</h2>
        <p role="status">{connected ? "Loading plan details..." : "Connecting..."}</p>
      </main>
    );
  }

  const rows = [
    { label: "Tool calls", used: data.usage.tool_calls, limit: data.usage.tool_calls_limit },
    { label: "Sales reports", used: data.usage.reports, limit: data.usage.reports_limit },
    { label: "Bulk imports", used: data.usage.imports, limit: data.usage.imports_limit },
  ];

  return (
    <main className="widget" style={{ maxHeight: 460 }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>{data.plan_name} Plan</h2>
          <p style={{ margin: "4px 0 0", opacity: 0.8, fontSize: 13 }}>
            Status: <strong>{data.status}</strong> · Period: {data.month}
          </p>
        </div>
        <span style={{ fontWeight: 600, fontSize: 16 }}>
          {data.price_monthly_usd === 0 ? "Free" : `$${data.price_monthly_usd}/mo`}
        </span>
      </header>

      <section style={{ marginTop: 14, display: "grid", gap: 10 }}>
        {rows.map((r) => {
          const percent = pct(r.used, r.limit);
          return (
            <div key={r.label}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 4 }}>
                <span>{r.label}</span>
                <span>
                  {r.used} / {r.limit} ({percent}%)
                </span>
              </div>
              <div
                style={{
                  height: 8,
                  borderRadius: 999,
                  background: "var(--color-border-primary, rgba(128,128,128,0.25))",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    width: `${percent}%`,
                    height: "100%",
                    background: percent >= 90 ? "#d97706" : "var(--color-text-info, #2563eb)",
                  }}
                />
              </div>
            </div>
          );
        })}
      </section>

      <footer style={{ marginTop: 14, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12, opacity: 0.75 }}>Resets: {data.reset_at.slice(0, 10)} (UTC)</span>
        {data.listing_mode === "standard" && data.upgrade_url && data.plan_id !== "team" && (
          <button
            type="button"
            onClick={() => void openExternal(data.upgrade_url!)}
            style={{ minHeight: 44, padding: "8px 14px", cursor: "pointer" }}
          >
            Upgrade on Stripe
          </button>
        )}
      </footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<MyPlanWidget />);
