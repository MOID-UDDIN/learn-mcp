import { createRoot } from "react-dom/client";
import { useState } from "react";
import { DashboardOutput, type DashboardInput } from "../../contracts/dashboard";
import { useMcpApp } from "../shared/useMcpApp";
import type { z } from "zod";

type DashboardData = z.infer<typeof DashboardOutput>;
type Breakdown = z.infer<typeof DashboardInput>["breakdown"];
const labels: Record<Breakdown, string> = { month: "Month", product: "Product", customer: "Customer" };

function Kpis({ revenue, order_count }: DashboardData) {
  return <dl className="dashboard-kpis">
    <div><dt>Sales revenue</dt><dd>{revenue}</dd></div>
    <div><dt>Orders</dt><dd>{order_count.toLocaleString()}</dd></div>
  </dl>;
}

function BreakdownTable({ breakdown, rows }: DashboardData) {
  return <div className="dashboard-table"><table>
    <thead><tr><th scope="col">{labels[breakdown]}</th><th scope="col">Revenue</th></tr></thead>
    <tbody>{rows.map(({ label, revenue }, index) => <tr key={index}>
      <th scope="row">{label}</th><td>{revenue}</td>
    </tr>)}</tbody>
  </table></div>;
}

function BreakdownChart({ breakdown, rows }: DashboardData) {
  const max = Math.max(1, ...rows.map(({ revenue }) => Math.abs(Number(revenue))));
  return <ul className="dashboard-chart" aria-label={`Revenue by ${labels[breakdown].toLowerCase()}`}>
    {rows.map(({ label, revenue }, index) => <li key={index}>
      <span>{label}</span>
      <span className="dashboard-track" aria-hidden="true">
        <span style={{ width: `${Math.abs(Number(revenue)) / max * 100}%` }} />
      </span>
      <strong>{revenue}</strong>
    </li>)}
  </ul>;
}

function Dashboard() {
  const { data, setData, callTool, loading, toolError, updateModelContext } = useMcpApp<DashboardData>("Stockroom Sales Dashboard");
  const [localError, setLocalError] = useState<string | null>(null);
  const parsed = DashboardOutput.safeParse(data);
  if (!parsed.success) return <main className="widget"><p role="status">
    {toolError ?? "Waiting for sales dashboard data."}
  </p></main>;
  const current = parsed.data;
  const hasBreakdown = current.panels.some((panel) => panel !== "kpi");

  async function changeBreakdown(breakdown: Breakdown) {
    if (breakdown === current.breakdown) return;
    setLocalError(null);
    const { date_from, date_to, panels } = current;
    const result = await callTool<DashboardData>("show_sales_dashboard", { date_from, date_to, panels, breakdown });
    const next = DashboardOutput.safeParse(result.data);
    if (!next.success) {
      if (!result.error) setLocalError("The dashboard returned an invalid breakdown.");
      return;
    }
    setData(next.data);
    await updateModelContext(`Dashboard currently shows ${labels[breakdown].toLowerCase()} revenue for ${date_from} through ${date_to}.`);
  }

  return <main className="widget">
    <header><h1>Sales dashboard</h1><p>{current.date_from} to {current.date_to} · {current.currency}</p></header>
    {hasBreakdown && <label>Break down by{" "}
      <select value={current.breakdown} disabled={loading} onChange={(event) => {
        const choice = event.currentTarget.value;
        if (choice === "month" || choice === "product" || choice === "customer") void changeBreakdown(choice);
      }}>
        {Object.entries(labels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
      </select>
    </label>}
    {(toolError || localError) && <p role="alert">{toolError ?? localError}</p>}
    {hasBreakdown && current.rows.length === 0 && <p>No sales breakdown for this period.</p>}
    {hasBreakdown && current.breakdown !== "month" && current.rows.length === 24 && <p>Showing the top 24 by revenue.</p>}
    {current.panels.map((panel) => {
      if (panel === "kpi") return <Kpis key={panel} {...current} />;
      if (current.rows.length === 0) return null;
      return panel === "table" ? <BreakdownTable key={panel} {...current} /> : <BreakdownChart key={panel} {...current} />;
    })}
  </main>;
}

createRoot(document.getElementById("root")!).render(<Dashboard />);
