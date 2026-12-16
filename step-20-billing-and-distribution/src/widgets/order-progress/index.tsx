import { createRoot } from "react-dom/client";
import { useMcpApp } from "../shared/useMcpApp";

type Draft = {
  has_draft: boolean;
  customer_id: string | null;
  order_date: string | null;
  items: { product_id: string; quantity: number }[];
};
type Import = {
  import_id: string;
  status: string;
  rows_done: number;
  rows_failed: number;
  total_rows: number;
  is_finished: boolean;
  failed_rows_sample: { row_number: number; reason: string }[];
};

function Status() {
  const { data, setData, toolError, loading, callTool } = useMcpApp<Draft | Import>("Stockroom Order Progress");
  if (toolError && !data) return <main className="widget"><p role="alert">{toolError}</p></main>;
  if (!data) return <main className="widget"><p role="status">Waiting for order progress.</p></main>;
  if ("has_draft" in data) return <main className="widget">
    <h2>Draft order</h2>
    {data.has_draft ? <>
      <p>{data.customer_id} · {data.order_date}</p>
      <table><thead><tr><th scope="col">Product</th><th scope="col">Quantity</th></tr></thead>
        <tbody>{data.items.map(({ product_id, quantity }) => <tr key={product_id}>
          <th scope="row">{product_id}</th><td>{quantity}</td>
        </tr>)}</tbody>
      </table>
    </> : <p>No active draft.</p>}
  </main>;

  const importId = data.import_id;
  async function refresh() {
    const result = await callTool<Import>("get_import_status", { import_id: importId });
    if (result.data) setData(result.data);
  }
  return <main className="widget">
    <h2>Order import</h2>
    <p role="status">{data.status} · {data.rows_done} imported, {data.rows_failed} failed, {data.total_rows} total</p>
    {toolError && <p role="alert">{toolError}</p>}
    {data.failed_rows_sample.length > 0 && <ul>{data.failed_rows_sample.map((row) =>
      <li key={row.row_number}>Row {row.row_number} · {row.reason}</li>,
    )}</ul>}
    {!data.is_finished && <button disabled={loading} onClick={() => void refresh()}>Refresh import</button>}
  </main>;
}

createRoot(document.getElementById("root")!).render(<Status />);
