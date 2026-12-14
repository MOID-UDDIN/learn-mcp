import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { useMcpApp } from "../shared/useMcpApp";
import type { z } from "zod";
import type { ReportStatusSchema } from "../../contracts/report-status";

type Report = z.infer<typeof ReportStatusSchema>;
type InitialResult = Report | { taskId: string };
const terminal = new Set(["published", "cancelled", "failed", "refused", "expired"]);

function TaskStatus() {
  const { data, connected, callTool, toolError, loading } = useMcpApp<InitialResult>("Stockroom Report Status");
  const id = data && ("taskId" in data ? data.taskId : data.run_id);
  const [latest, setLatest] = useState<Report | null>(null);
  const report = latest?.run_id === id ? latest : data && "run_id" in data ? data : null;
  const finished = report && terminal.has(report.status);
  const autoPaused = finished || report?.status === "awaiting_approval";

  async function refresh(runId: string) {
    const result = await callTool<Report>("get_report_status", { run_id: runId });
    if (result.data) setLatest(result.data);
    return result.data;
  }

  useEffect(() => {
    if (!connected || !id || autoPaused) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    const delays = [10_000, 20_000, 40_000, 60_000];

    function schedule(runId: string) {
      if (closed || document.hidden || attempt >= delays.length) return;
      const delay = delays[attempt++];
      timer = setTimeout(async () => {
        if (closed || document.hidden) return;
        const result = await callTool<Report>("get_report_status", { run_id: runId });
        if (closed || !result.data) return;
        setLatest(result.data);
        if (!terminal.has(result.data.status) && result.data.status !== "awaiting_approval") {
          schedule(runId);
        }
      }, delay);
    }

    function onVisibilityChange() {
      if (closed) return;
      if (document.hidden) {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
      } else if (timer === undefined) {
        schedule(id);
      }
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    schedule(id);
    return () => {
      closed = true;
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [autoPaused, callTool, connected, id]);

  return <main className="widget">
    <h2>Sales report</h2>
    <p role="status">{toolError ?? report?.current_step ?? (id ? "Starting report" : "Waiting for report status")}</p>
    {id && !finished && <button disabled={!connected || loading} onClick={() => void refresh(id)}>Refresh report</button>}
    {report?.reason && <p>{report.reason}</p>}
    {report?.report && <>
      <p>Total revenue <strong>{report.report.revenue}</strong></p>
      {([
        ["Monthly revenue", report.report.months],
        ["Top products", report.report.products],
        ["Top customers", report.report.customers],
      ] as const).map(([label, rows]) => <section key={label}>
        <h3>{label}</h3>
        <table><thead><tr><th scope="col">Name or period</th><th scope="col">Revenue</th></tr></thead>
          <tbody>{rows.map(({ key, revenue }) => <tr key={key}><td>{key}</td><td>{revenue}</td></tr>)}</tbody>
        </table>
      </section>)}
    </>}
  </main>;
}

createRoot(document.getElementById("root")!).render(<TaskStatus />);
