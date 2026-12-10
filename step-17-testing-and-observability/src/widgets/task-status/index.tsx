import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { useMcpApp } from "../shared/useMcpApp";
import type { z } from "zod";
import type { ReportStatusSchema } from "../../contracts/report-status";

type Report = z.infer<typeof ReportStatusSchema>;
type InitialResult = Report | { taskId: string };
const terminal = new Set(["published", "cancelled", "failed", "refused", "expired"]);

function TaskStatus() {
  const { data, connected, callTool, toolError } = useMcpApp<InitialResult>("Stockroom Report Status");
  const id = data && ("taskId" in data ? data.taskId : data.run_id);
  const [latest, setLatest] = useState<Report | null>(null);
  const report = latest?.run_id === id ? latest : data && "run_id" in data ? data : null;
  const finished = report && terminal.has(report.status);

  useEffect(() => {
    if (!connected || !id || finished) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh(runId: string) {
      const result = await callTool<Report>("get_report_status", { run_id: runId });
      if (closed) return;
      if (result.data) setLatest(result.data);
      if (result.data && !terminal.has(result.data.status)) timer = setTimeout(() => void refresh(runId), 5000);
    }
    timer = setTimeout(() => void refresh(id), 5000);
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [callTool, connected, finished, id]);

  return <main className="widget">
    <h2>Sales report</h2>
    <p role="status">{toolError ?? report?.current_step ?? (id ? "Starting report" : "Waiting for report status")}</p>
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
