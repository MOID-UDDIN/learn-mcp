import type { Client } from "pg";
import { DashboardOutput, type DashboardInput } from "./contracts/dashboard";
import type { z } from "zod";

export async function readSalesDashboard(client: Client, orgId: string, input: z.infer<typeof DashboardInput>) {
  const { date_from, date_to, breakdown } = input;
  const panels = [...new Set(input.panels)];
  // Only static SQL fragments selected by the validated dimension enter the statement.
  const dimension = {
    month: "to_char(o.order_date, 'YYYY-MM')",
    product: "item.product_id",
    customer: "o.customer_id",
  }[breakdown];
  const label = {
    month: "g.dimension",
    product: "COALESCE(p.name, g.dimension)",
    customer: "COALESCE(c.name, g.dimension)",
  }[breakdown];
  const lookup = {
    month: "",
    product: "LEFT JOIN sales.products p ON p.org_id = $1 AND p.product_id = g.dimension",
    customer: "LEFT JOIN sales.customers c ON c.org_id = $1 AND c.customer_id = g.dimension",
  }[breakdown];
  const rank = breakdown === "month" ? "g.dimension" : "g.revenue DESC, g.dimension";
  const detail = panels.some((panel) => panel !== "kpi");
  const rowsSql = detail ? `(
    SELECT jsonb_agg(jsonb_build_object('label', ranked.label, 'revenue', ranked.revenue)
                     ORDER BY ranked.position)
    FROM (
      SELECT ${label} AS label, g.revenue::text AS revenue,
             row_number() OVER (ORDER BY ${rank}) AS position
      FROM (SELECT dimension, SUM(amount) AS revenue FROM lines WHERE dimension IS NOT NULL GROUP BY dimension) g
      ${lookup}
      ORDER BY ${rank}
      LIMIT 24
    ) ranked
  )` : "'[]'::jsonb";
  const result = await client.query(
    `WITH lines AS MATERIALIZED (
      SELECT o.order_id, ${detail ? dimension : "NULL::text"} AS dimension,
             item.quantity * item.unit_price AS amount
      FROM sales.orders o
      LEFT JOIN sales.order_items item ON item.org_id = o.org_id AND item.order_id = o.order_id
      WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date
    )
    SELECT COALESCE((SELECT currency FROM sales.company_settings WHERE org_id = $1), 'USD') AS currency,
           COALESCE(SUM(amount), 0)::text AS revenue,
           COUNT(DISTINCT order_id)::int AS order_count,
           COALESCE(${rowsSql}, '[]'::jsonb) AS rows
    FROM lines`,
    [orgId, date_from, date_to],
  );
  return DashboardOutput.parse({ date_from, date_to, breakdown, panels, ...result.rows[0] });
}
