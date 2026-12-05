import { AsyncLocalStorage } from "node:async_hooks";
import { requireMcpAuth } from "@better-auth/mcp";
import {
  McpServer,
} from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  type AuthFactoryOptions,
  createAuth,
  getCanonicalMcpResource,
  isAdminRole,
  verifyUserOrgMembership,
} from "./auth";
import { handleAuthUiRequest } from "./auth-ui";
import { withDb } from "./db";

// ---------------------------------------------------------------------------
// Shared Zod schemas
// ---------------------------------------------------------------------------

const ListCompanyMembersInputSchema = z.object({
  limit: z
    .number()
    .int()
    .min(1, "Limit must be at least 1.")
    .max(100, "Limit must be 100 or fewer.")
    .default(50)
    .describe("Maximum number of company members to return (1 to 100, default 50)."),
  offset: z
    .number()
    .int()
    .min(0, "Offset must be 0 or greater.")
    .default(0)
    .describe("Pagination offset (0 or greater, default 0)."),
});

const CompanyMemberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
  joinedAt: z.string(),
});

const ListCompanyMembersOutputSchema = z.object({
  organizationId: z.string(),
  members: z.array(CompanyMemberSchema),
  count: z.number().int().min(0),
  hasMore: z.boolean(),
});

// The ten named business questions.
// Fixed SQL runs for each — the model never writes or passes raw SQL.
const BusinessQuestionEnum = z.enum([
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "order_count_by_month",
  "average_order_value",
  "sales_by_city",
  "total_revenue",
  "repeat_customers",
  "total_units_sold",
]);
type BusinessQuestion = z.infer<typeof BusinessQuestionEnum>;

const AnswerBusinessQuestionInputSchema = z.object({
  question: BusinessQuestionEnum.describe(
    "Named business question answered with a fixed, pre-approved SQL query. " +
    "Options: monthly_revenue, top_products, best_customers, revenue_by_category, " +
    "order_count_by_month, average_order_value, sales_by_city, total_revenue, " +
    "repeat_customers, total_units_sold.",
  ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(10)
    .describe("Maximum number of rows to return for ranked results (1–100, default 10)."),
  date_from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "date_from must be YYYY-MM-DD")
    .optional()
    .describe("Optional inclusive start date filter (YYYY-MM-DD). Applied to order_date where relevant."),
  date_to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "date_to must be YYYY-MM-DD")
    .optional()
    .describe("Optional inclusive end date filter (YYYY-MM-DD). Applied to order_date where relevant."),
});

const AnswerBusinessQuestionOutputSchema = z.object({
  question: BusinessQuestionEnum,
  rows: z.array(z.record(z.string(), z.unknown())),
  count: z.number().int().min(0),
  date_from: z.string().optional(),
  date_to: z.string().optional(),
  note: z.string().optional(),
});

const DescribeSchemaOutputSchema = z.object({
  tables: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      columns: z.array(z.object({
        name: z.string(),
        type: z.string(),
        nullable: z.boolean(),
        note: z.string().optional(),
      })),
      primaryKey: z.array(z.string()),
      foreignKeys: z.array(z.object({
        columns: z.array(z.string()),
        referencesTable: z.string(),
        referencesColumns: z.array(z.string()),
      })),
    }),
  ),
  relationships: z.array(z.string()),
  normalization_notes: z.string(),
});

const CompareDesignsInputSchema = z.object({
  question: BusinessQuestionEnum.describe(
    "Named question to run against both the flat staging table and the normalized tables. " +
    "Shows how the flat design causes anomalies and how normalization fixes them.",
  ),
});

const CompareDesignsOutputSchema = z.object({
  question: BusinessQuestionEnum,
  flat_result: z.object({
    rows: z.array(z.record(z.string(), z.unknown())),
    row_count: z.number().int(),
    anomalies: z.array(z.string()),
  }),
  normalized_result: z.object({
    rows: z.array(z.record(z.string(), z.unknown())),
    row_count: z.number().int(),
  }),
  revenue_delta_note: z.string(),
  summary: z.string(),
});

// ---------------------------------------------------------------------------
// Request-scoped context
// ---------------------------------------------------------------------------

export interface RequestAuthContext {
  userId: string;
  orgId: string;
  role: string;
  scopes: ReadonlySet<string>;
}

interface RequestStore {
  env: Env;
  auth: RequestAuthContext;
}

const requestStorage = new AsyncLocalStorage<RequestStore>();

function getRequestStore(): RequestStore {
  const store = requestStorage.getStore();
  if (!store) {
    throw new Error("Request context is unavailable outside an active authenticated request.");
  }
  return store;
}

function getRequestAuthDb(): D1Database {
  return getRequestStore().env.AUTH_DB;
}

function getRequestDatabaseUrl(): string {
  return getRequestStore().env.DATABASE_URL;
}

export function getRequestAuth(): RequestAuthContext {
  const auth = getRequestStore().auth;
  if (!auth.userId || !auth.orgId) {
    throw new Error("Verified userId and orgId are required.");
  }
  return auth;
}

function insufficientScopeMeta(requiredScope: "members:read" | "sales:read") {
  const resource = getCanonicalMcpResource(getRequestStore().env.BETTER_AUTH_URL);
  const metadataUrl = new URL("/.well-known/oauth-protected-resource/mcp", resource).href;
  return {
    "mcp/www_authenticate": [
      `Bearer resource_metadata="${metadataUrl}", error="insufficient_scope", error_description="Additional OAuth permission required", scope="sales:read ${requiredScope}"`,
    ],
  };
}

function readErrorResult(action: string) {
  return {
    isError: true as const,
    content: [{
      type: "text" as const,
      text: `Unable to ${action} right now due to a temporary error. This read operation is idempotent; you may safely try again.`,
    }],
  };
}

// ---------------------------------------------------------------------------
// Fixed SQL queries for answer_business_question
//
// Every query:
//  - Is scoped by org_id ($1) taken exclusively from the verified auth token.
//  - Uses parameterized placeholders ($1, $2, …) — no string interpolation.
//  - Is read-only (SELECT only).
//  - Avoids double-counting by joining orders → order_items (not flat_sales).
// ---------------------------------------------------------------------------

function buildQuery(
  question: BusinessQuestion,
  orgId: string,
  limit: number,
  dateFrom: string | undefined,
  dateTo: string | undefined,
): { text: string; values: unknown[] } {
  // $1 = org_id always.
  // For queries with LIMIT: $2 = limit, $3 = date_from (if set), $4 = date_to (if both set).
  // For total_revenue (no LIMIT): $2 = date_from (if set), $3 = date_to (if both set).
  // The dateFilter helper takes the placeholder offset as an argument.
  const makeDateFilter = (alias: string, offset: number) => {
    const parts: string[] = [];
    if (dateFrom) parts.push(`${alias}.order_date >= $${offset}`);
    if (dateTo)   parts.push(`${alias}.order_date <= $${offset + (dateFrom ? 1 : 0)}`);
    return parts.length ? " AND " + parts.join(" AND ") : "";
  };
  const dateValues: unknown[] = [];
  if (dateFrom) dateValues.push(dateFrom);
  if (dateTo)   dateValues.push(dateTo);

  switch (question) {
    // Total revenue per calendar month, most recent first.
    case "monthly_revenue":
      return {
        text: `
          SELECT
            TO_CHAR(o.order_date, 'YYYY-MM') AS month,
            SUM(oi.unit_price * oi.quantity)::numeric(14,2) AS revenue,
            COUNT(DISTINCT o.order_id) AS orders,
            COUNT(oi.product_id) AS line_items
          FROM sales.orders o
          JOIN sales.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = $1${makeDateFilter("o", 3)}
          GROUP BY TO_CHAR(o.order_date, 'YYYY-MM')
          ORDER BY month DESC
          LIMIT $2`,
        values: [orgId, limit, ...dateValues],
      };

    // Products ranked by total revenue.
    case "top_products":
      return {
        text: `
          SELECT
            p.product_id,
            p.name AS product_name,
            c.name AS category,
            SUM(oi.unit_price * oi.quantity)::numeric(14,2) AS revenue,
            SUM(oi.quantity) AS units_sold
          FROM sales.order_items oi
          JOIN sales.orders o
            ON o.org_id = oi.org_id AND o.order_id = oi.order_id
          JOIN sales.products p
            ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          JOIN sales.categories c
            ON c.org_id = p.org_id AND c.category_id = p.category_id
          WHERE oi.org_id = $1${makeDateFilter("o", 3)}
          GROUP BY p.product_id, p.name, c.name
          ORDER BY revenue DESC
          LIMIT $2`,
        values: [orgId, limit, ...dateValues],
      };

    // Customers ranked by total spend.
    case "best_customers":
      return {
        text: `
          SELECT
            cu.customer_id,
            cu.name AS customer_name,
            cu.city,
            SUM(oi.unit_price * oi.quantity)::numeric(14,2) AS total_spent,
            COUNT(DISTINCT o.order_id) AS order_count
          FROM sales.customers cu
          JOIN sales.orders o
            ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
          JOIN sales.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE cu.org_id = $1${makeDateFilter("o", 3)}
          GROUP BY cu.customer_id, cu.name, cu.city
          ORDER BY total_spent DESC
          LIMIT $2`,
        values: [orgId, limit, ...dateValues],
      };

    // Total revenue broken down by product category.
    case "revenue_by_category":
      return {
        text: `
          SELECT
            c.name AS category,
            SUM(oi.unit_price * oi.quantity)::numeric(14,2) AS revenue,
            COUNT(DISTINCT oi.product_id) AS products,
            SUM(oi.quantity) AS units_sold
          FROM sales.order_items oi
          JOIN sales.orders o
            ON o.org_id = oi.org_id AND o.order_id = oi.order_id
          JOIN sales.products p
            ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          JOIN sales.categories c
            ON c.org_id = p.org_id AND c.category_id = p.category_id
          WHERE oi.org_id = $1${makeDateFilter("o", 3)}
          GROUP BY c.name
          ORDER BY revenue DESC
          LIMIT $2`,
        values: [orgId, limit, ...dateValues],
      };

    // Number of distinct orders placed per calendar month.
    case "order_count_by_month":
      return {
        text: `
          SELECT
            TO_CHAR(order_date, 'YYYY-MM') AS month,
            COUNT(order_id) AS order_count
          FROM sales.orders
          WHERE org_id = $1${makeDateFilter("sales.orders", 3)}
          GROUP BY TO_CHAR(order_date, 'YYYY-MM')
          ORDER BY month DESC
          LIMIT $2`,
        values: [orgId, limit, ...dateValues],
      };

    // Average value of a single order (sum of its line items / number of orders).
    case "average_order_value":
      return {
        text: `
          SELECT
            TO_CHAR(o.order_date, 'YYYY-MM') AS month,
            COUNT(DISTINCT o.order_id) AS orders,
            SUM(oi.unit_price * oi.quantity)::numeric(14,2) AS total_revenue,
            (SUM(oi.unit_price * oi.quantity) /
             NULLIF(COUNT(DISTINCT o.order_id), 0))::numeric(14,2) AS avg_order_value
          FROM sales.orders o
          JOIN sales.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = $1${makeDateFilter("o", 3)}
          GROUP BY TO_CHAR(o.order_date, 'YYYY-MM')
          ORDER BY month DESC
          LIMIT $2`,
        values: [orgId, limit, ...dateValues],
      };

    // Revenue broken down by customer city (uses normalized, consistent city names).
    case "sales_by_city":
      return {
        text: `
          SELECT
            cu.city,
            COUNT(DISTINCT o.order_id) AS orders,
            COUNT(DISTINCT cu.customer_id) AS customers,
            SUM(oi.unit_price * oi.quantity)::numeric(14,2) AS revenue
          FROM sales.customers cu
          JOIN sales.orders o
            ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
          JOIN sales.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE cu.org_id = $1${makeDateFilter("o", 3)}
          GROUP BY cu.city
          ORDER BY revenue DESC
          LIMIT $2`,
        values: [orgId, limit, ...dateValues],
      };

    // Single row: overall revenue, order count and line-item count.
    // No LIMIT — always returns one row. Date placeholders start at $2.
    case "total_revenue":
      return {
        text: `
          SELECT
            SUM(oi.unit_price * oi.quantity)::numeric(14,2) AS total_revenue,
            COUNT(DISTINCT o.order_id) AS total_orders,
            COUNT(oi.product_id) AS total_line_items,
            MIN(o.order_date)::text AS earliest_order,
            MAX(o.order_date)::text AS latest_order
          FROM sales.orders o
          JOIN sales.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = $1${makeDateFilter("o", 2)}`,
        values: [orgId, ...dateValues],
      };

    // Customers who placed more than one order (loyal customers).
    case "repeat_customers":
      return {
        text: `
          SELECT
            cu.customer_id,
            cu.name AS customer_name,
            cu.city,
            COUNT(DISTINCT o.order_id) AS order_count,
            SUM(oi.unit_price * oi.quantity)::numeric(14,2) AS total_spent
          FROM sales.customers cu
          JOIN sales.orders o
            ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
          JOIN sales.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE cu.org_id = $1${makeDateFilter("o", 3)}
          GROUP BY cu.customer_id, cu.name, cu.city
          HAVING COUNT(DISTINCT o.order_id) > 1
          ORDER BY order_count DESC, total_spent DESC
          LIMIT $2`,
        values: [orgId, limit, ...dateValues],
      };

    // Total units sold per product, highest first.
    case "total_units_sold":
      return {
        text: `
          SELECT
            p.product_id,
            p.name AS product_name,
            c.name AS category,
            SUM(oi.quantity) AS units_sold,
            SUM(oi.unit_price * oi.quantity)::numeric(14,2) AS revenue
          FROM sales.order_items oi
          JOIN sales.orders o
            ON o.org_id = oi.org_id AND o.order_id = oi.order_id
          JOIN sales.products p
            ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          JOIN sales.categories c
            ON c.org_id = p.org_id AND c.category_id = p.category_id
          WHERE oi.org_id = $1${makeDateFilter("o", 3)}
          GROUP BY p.product_id, p.name, c.name
          ORDER BY units_sold DESC
          LIMIT $2`,
        values: [orgId, limit, ...dateValues],
      };
  }
}

// ---------------------------------------------------------------------------
// Fixed flat-design queries for compare_designs
//
// Each mirrors a normalized query but runs against staging.flat_sales.
// Revenue figures will differ by +586.40 because the flat table's two
// multi-product rows stored only the first product's value.
// ---------------------------------------------------------------------------

function buildFlatQuery(
  question: BusinessQuestion,
  orgId: string,
): { text: string; values: unknown[] } {
  switch (question) {
    case "monthly_revenue":
      return {
        text: `SELECT TO_CHAR(order_date,'YYYY-MM') AS month,
                      SUM(line_total)::numeric(14,2) AS revenue
               FROM staging.flat_sales
               WHERE org_id=$1
               GROUP BY TO_CHAR(order_date,'YYYY-MM')
               ORDER BY month DESC LIMIT 12`,
        values: [orgId],
      };
    case "top_products":
      return {
        text: `SELECT product_id, product_name,
                      SUM(line_total)::numeric(14,2) AS revenue
               FROM staging.flat_sales
               WHERE org_id=$1 AND product_id NOT LIKE '%,%'
               GROUP BY product_id, product_name
               ORDER BY revenue DESC LIMIT 10`,
        values: [orgId],
      };
    case "best_customers":
      return {
        text: `SELECT customer_id, customer_name,
                      COUNT(DISTINCT customer_city) AS city_spellings,
                      SUM(line_total)::numeric(14,2) AS total_spent
               FROM staging.flat_sales
               WHERE org_id=$1
               GROUP BY customer_id, customer_name
               ORDER BY total_spent DESC LIMIT 10`,
        values: [orgId],
      };
    case "revenue_by_category":
      return {
        text: `SELECT product_category AS category,
                      SUM(line_total)::numeric(14,2) AS revenue
               FROM staging.flat_sales
               WHERE org_id=$1 AND product_id NOT LIKE '%,%'
               GROUP BY product_category
               ORDER BY revenue DESC`,
        values: [orgId],
      };
    case "order_count_by_month":
      return {
        text: `SELECT TO_CHAR(order_date,'YYYY-MM') AS month,
                      COUNT(DISTINCT order_id) AS order_count
               FROM staging.flat_sales
               WHERE org_id=$1
               GROUP BY TO_CHAR(order_date,'YYYY-MM')
               ORDER BY month DESC LIMIT 12`,
        values: [orgId],
      };
    case "average_order_value":
      return {
        text: `SELECT TO_CHAR(order_date,'YYYY-MM') AS month,
                      COUNT(DISTINCT order_id) AS orders,
                      (SUM(line_total)/NULLIF(COUNT(DISTINCT order_id),0))::numeric(14,2) AS avg_order_value
               FROM staging.flat_sales
               WHERE org_id=$1
               GROUP BY TO_CHAR(order_date,'YYYY-MM')
               ORDER BY month DESC LIMIT 12`,
        values: [orgId],
      };
    case "sales_by_city":
      return {
        // The flat design has inconsistent city spellings — the same customer
        // appears under multiple cities, inflating the city count.
        text: `SELECT customer_city AS city,
                      COUNT(DISTINCT order_id) AS orders,
                      SUM(line_total)::numeric(14,2) AS revenue
               FROM staging.flat_sales
               WHERE org_id=$1
               GROUP BY customer_city
               ORDER BY revenue DESC`,
        values: [orgId],
      };
    case "total_revenue":
      return {
        text: `SELECT SUM(line_total)::numeric(14,2) AS total_revenue,
                      COUNT(DISTINCT order_id) AS total_orders,
                      MIN(order_date)::text AS earliest_order,
                      MAX(order_date)::text AS latest_order
               FROM staging.flat_sales
               WHERE org_id=$1`,
        values: [orgId],
      };
    case "repeat_customers":
      return {
        text: `SELECT customer_id, customer_name,
                      COUNT(DISTINCT order_id) AS order_count,
                      SUM(line_total)::numeric(14,2) AS total_spent
               FROM staging.flat_sales
               WHERE org_id=$1
               GROUP BY customer_id, customer_name
               HAVING COUNT(DISTINCT order_id) > 1
               ORDER BY order_count DESC LIMIT 10`,
        values: [orgId],
      };
    case "total_units_sold":
      return {
        text: `SELECT product_id, product_name,
                      SUM(quantity) AS units_sold
               FROM staging.flat_sales
               WHERE org_id=$1 AND product_id NOT LIKE '%,%'
               GROUP BY product_id, product_name
               ORDER BY units_sold DESC LIMIT 10`,
        values: [orgId],
      };
  }
}

// Anomaly descriptions per question for compare_designs.
function flatAnomalies(question: BusinessQuestion): string[] {
  const cityNote =
    "UPDATE anomaly: customer_city is repeated on every order line. " +
    "CUST-01 (Karachi Traders) appears with 3 different city spellings " +
    "('Karachi', 'Karāchi', 'Karachi, Sindh'), so this city-level query " +
    "over-counts distinct cities and splits revenue across the variants.";

  const multiProductNote =
    "INSERT/1NF anomaly: 2 rows contain comma-separated product_id values " +
    "('PROD-02, PROD-08' and 'PROD-01, PROD-05'). These rows are excluded " +
    "by the WHERE NOT LIKE '%,%' filter, so their revenue is missing from " +
    "the flat total (delta: −586.40 vs the normalized design).";

  const deleteNote =
    "DELETE anomaly: PROD-09 appears in only one order (ORD-045). " +
    "Cancelling that order would delete the only record of this product — " +
    "its name, category and price would vanish from the flat table entirely.";

  switch (question) {
    case "sales_by_city":
    case "best_customers":
      return [cityNote, multiProductNote, deleteNote];
    case "top_products":
    case "revenue_by_category":
    case "total_units_sold":
      return [multiProductNote, deleteNote];
    case "total_revenue":
      return [multiProductNote, cityNote, deleteNote];
    default:
      return [multiProductNote, deleteNote];
  }
}

// ---------------------------------------------------------------------------
// Static schema description (the shape never changes at runtime)
// ---------------------------------------------------------------------------

const SCHEMA_DESCRIPTION = {
  tables: [
    {
      name: "sales.categories",
      description: "One row per product category. Extracted in 3NF to remove the transitive dependency product_id → category_id → category_name.",
      columns: [
        { name: "org_id", type: "TEXT", nullable: false, note: "Tenant identifier. Part of every primary key." },
        { name: "category_id", type: "TEXT", nullable: false, note: "Slugified category name (e.g. 'grains', 'oils')." },
        { name: "name", type: "TEXT", nullable: false },
      ],
      primaryKey: ["org_id", "category_id"],
      foreignKeys: [],
    },
    {
      name: "sales.products",
      description: "One row per product. Extracted in 2NF: product facts no longer repeat on every order line. current_price is the present catalog price; the sale price at the time of an order is stored on order_items.",
      columns: [
        { name: "org_id", type: "TEXT", nullable: false },
        { name: "product_id", type: "TEXT", nullable: false },
        { name: "category_id", type: "TEXT", nullable: false },
        { name: "name", type: "TEXT", nullable: false },
        { name: "current_price", type: "NUMERIC(10,2)", nullable: false, note: "Current catalog price. May differ from historical sale prices." },
      ],
      primaryKey: ["org_id", "product_id"],
      foreignKeys: [{ columns: ["org_id", "category_id"], referencesTable: "sales.categories", referencesColumns: ["org_id", "category_id"] }],
    },
    {
      name: "sales.customers",
      description: "One row per customer. City resolved by majority spelling (most-frequent value per customer). Extracted in 2NF.",
      columns: [
        { name: "org_id", type: "TEXT", nullable: false },
        { name: "customer_id", type: "TEXT", nullable: false },
        { name: "name", type: "TEXT", nullable: false },
        { name: "email", type: "TEXT", nullable: false },
        { name: "city", type: "TEXT", nullable: false, note: "Canonical city resolved from inconsistent source data by majority vote." },
      ],
      primaryKey: ["org_id", "customer_id"],
      foreignKeys: [],
    },
    {
      name: "sales.orders",
      description: "One row per order. Extracted in 2NF: order_date and customer_id depend on order_id, not on which products were ordered.",
      columns: [
        { name: "org_id", type: "TEXT", nullable: false },
        { name: "order_id", type: "TEXT", nullable: false },
        { name: "customer_id", type: "TEXT", nullable: false },
        { name: "order_date", type: "DATE", nullable: false },
      ],
      primaryKey: ["org_id", "order_id"],
      foreignKeys: [{ columns: ["org_id", "customer_id"], referencesTable: "sales.customers", referencesColumns: ["org_id", "customer_id"] }],
    },
    {
      name: "sales.order_items",
      description: "One row per order line (one product on one order). unit_price is the SALE price at the time of the order — intentionally different from products.current_price. This is the 'copy on purpose' that preserves historical revenue even when catalog prices change.",
      columns: [
        { name: "org_id", type: "TEXT", nullable: false },
        { name: "order_id", type: "TEXT", nullable: false },
        { name: "product_id", type: "TEXT", nullable: false },
        { name: "quantity", type: "INTEGER", nullable: false, note: "CHECK quantity > 0" },
        { name: "unit_price", type: "NUMERIC(10,2)", nullable: false, note: "Sale price at time of order. CHECK unit_price > 0. Preserved independently of catalog changes." },
      ],
      primaryKey: ["org_id", "order_id", "product_id"],
      foreignKeys: [
        { columns: ["org_id", "order_id"], referencesTable: "sales.orders", referencesColumns: ["org_id", "order_id"] },
        { columns: ["org_id", "product_id"], referencesTable: "sales.products", referencesColumns: ["org_id", "product_id"] },
      ],
    },
  ],
  relationships: [
    "categories ──< products      (one category has many products)",
    "customers  ──< orders        (one customer places many orders)",
    "orders     ──< order_items   (one order has many line items)",
    "products   ──< order_items   (one product appears on many order lines)",
  ],
  normalization_notes:
    "The schema is in Third Normal Form (3NF). " +
    "1NF: every cell holds one atomic value — multi-product rows from the original spreadsheet were split into individual rows. " +
    "2NF: every non-key column depends on the whole primary key — customer and product facts extracted from order lines. " +
    "3NF: no transitive dependencies — category name lives in categories, not products. " +
    "Exception: order_items.unit_price breaks 3NF deliberately; it stores the historical sale price so revenue history is never altered by catalog price changes.",
};

// ---------------------------------------------------------------------------
// MCP server factory
// ---------------------------------------------------------------------------

function createServer(): McpServer {
  const authDb = getRequestAuthDb();
  const dbUrl = getRequestDatabaseUrl();
  const auth = getRequestAuth();

  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.1.0",
  });

  // ── list_company_members ──────────────────────────────────────────────────

  server.registerTool(
    "list_company_members",
    {
      description:
        "List members of the caller's verified Stockroom company (admin or owner role required). Returns each member's user ID, name, email, role, and join timestamp.",
      inputSchema: ListCompanyMembersInputSchema,
      outputSchema: ListCompanyMembersOutputSchema,
      _meta: { securitySchemes: [{ type: "oauth2", scopes: ["sales:read", "members:read"] }] },
      annotations: { title: "List Company Members", readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ limit, offset }) => {
      const liveAuth = getRequestAuth();
      if (!isAdminRole(liveAuth.role)) {
        return { isError: true, content: [{ type: "text", text: "Forbidden (403): Only company admins or owners may call list_company_members." }] };
      }
      if (!liveAuth.scopes.has("members:read")) {
        return { isError: true, _meta: insufficientScopeMeta("members:read"), content: [{ type: "text", text: "Forbidden (insufficient_scope): missing required 'members:read' scope to list company members." }] };
      }
      try {
        const rows = await authDb
          .prepare(
            `SELECT m.userId, u.name, u.email, m.role, m.createdAt AS joinedAt
             FROM member m
             JOIN user u ON u.id = m.userId
             WHERE m.organizationId = ?
             ORDER BY m.createdAt ASC
             LIMIT ? OFFSET ?`,
          )
          .bind(liveAuth.orgId, limit + 1, offset)
          .all<{ userId: string; name: string; email: string; role: string; joinedAt: string }>();
        const hasMore = rows.results.length > limit;
        const members = hasMore ? rows.results.slice(0, limit) : rows.results;
        const payload = { organizationId: liveAuth.orgId, members, count: members.length, hasMore };
        return {
          content: [{ type: "text", text: `Found ${members.length} member(s) in company ${liveAuth.orgId}.\n\n${JSON.stringify(payload, null, 2)}` }],
          structuredContent: payload,
        };
      } catch {
        return readErrorResult("list company members");
      }
    },
  );

  // ── describe_schema ───────────────────────────────────────────────────────

  server.registerTool(
    "describe_schema",
    {
      description:
        "Return the Stockroom sales database schema for the caller's company: tables, columns, primary keys, foreign keys, and relationships. " +
        "Call this first to understand the data model before answering business questions. " +
        "Covers the five normalized tables (categories, products, customers, orders, order_items). " +
        "Authentication tables and other tenants' data are never exposed.",
      inputSchema: z.object({}),
      outputSchema: DescribeSchemaOutputSchema,
      _meta: { securitySchemes: [{ type: "oauth2", scopes: ["sales:read"] }] },
      annotations: { title: "Describe Sales Schema", readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      if (!auth.scopes.has("sales:read")) {
        return { isError: true, _meta: insufficientScopeMeta("sales:read"), content: [{ type: "text", text: "Forbidden (insufficient_scope): missing required 'sales:read' scope." }] };
      }
      const summary = SCHEMA_DESCRIPTION.tables.map((t) =>
        `${t.name} (${t.columns.map((c) => c.name).join(", ")})`
      ).join("\n");
      return {
        content: [{ type: "text", text: `Stockroom sales schema for company ${auth.orgId}:\n\n${summary}\n\n${SCHEMA_DESCRIPTION.normalization_notes}` }],
        structuredContent: SCHEMA_DESCRIPTION,
      };
    },
  );

  // ── answer_business_question ──────────────────────────────────────────────

  server.registerTool(
    "answer_business_question",
    {
      description:
        "Answer one of ten named business questions about Stockroom sales data for the caller's company, " +
        "using a fixed, reviewed, parameterized SQL query. Never accepts or executes SQL written by the model. " +
        "Questions: monthly_revenue, top_products, best_customers, revenue_by_category, order_count_by_month, " +
        "average_order_value, sales_by_city, total_revenue, repeat_customers, total_units_sold. " +
        "Optionally filter by date_from and date_to (YYYY-MM-DD). " +
        "Call describe_schema first if you are unsure which question fits your goal.",
      inputSchema: AnswerBusinessQuestionInputSchema,
      outputSchema: AnswerBusinessQuestionOutputSchema,
      _meta: { securitySchemes: [{ type: "oauth2", scopes: ["sales:read"] }] },
      annotations: { title: "Answer Business Question", readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ question, limit, date_from, date_to }) => {
      if (!auth.scopes.has("sales:read")) {
        return { isError: true, _meta: insufficientScopeMeta("sales:read"), content: [{ type: "text", text: "Forbidden (insufficient_scope): missing required 'sales:read' scope." }] };
      }
      try {
        const { text, values } = buildQuery(question, auth.orgId, limit, date_from, date_to);
        const result = await withDb(dbUrl, (c) =>
          c.query<Record<string, unknown>>(text, values as unknown[])
        );
        const rows = result.rows;
        const payload = {
          question,
          rows,
          count: rows.length,
          date_from,
          date_to,
          note: rows.length === 0 ? "No data found for this question and filter combination." : undefined,
        };
        return {
          content: [{ type: "text", text: `${question} for company ${auth.orgId}${date_from ? ` from ${date_from}` : ""}${date_to ? ` to ${date_to}` : ""}:\n\n${JSON.stringify(rows, null, 2)}` }],
          structuredContent: payload,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error("[answer_business_question] error:", msg);
        return readErrorResult(`answer the '${question}' question`);
      }
    },
  );

  // ── compare_designs ───────────────────────────────────────────────────────

  server.registerTool(
    "compare_designs",
    {
      description:
        "Run the same named business question against both the flat staging table (staging.flat_sales) and the normalized 3NF tables (sales.*). " +
        "Shows how the flat design causes anomalies and how normalization fixes them. " +
        "Reports the actual revenue difference (+586.40) caused by multi-product cells in the flat data. " +
        "Use this to explain normalization to stakeholders. " +
        "Never modifies any database records.",
      inputSchema: CompareDesignsInputSchema,
      outputSchema: CompareDesignsOutputSchema,
      _meta: { securitySchemes: [{ type: "oauth2", scopes: ["sales:read"] }] },
      annotations: { title: "Compare Schema Designs", readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ question }) => {
      if (!auth.scopes.has("sales:read")) {
        return { isError: true, _meta: insufficientScopeMeta("sales:read"), content: [{ type: "text", text: "Forbidden (insufficient_scope): missing required 'sales:read' scope." }] };
      }
      try {
        const flatQ = buildFlatQuery(question, auth.orgId);
        const normQ = buildQuery(question, auth.orgId, 10, undefined, undefined);

        const [flatRes, normRes] = await withDb(dbUrl, async (c) => {
          const f = await c.query<Record<string, unknown>>(flatQ.text, flatQ.values as unknown[]);
          const n = await c.query<Record<string, unknown>>(normQ.text, normQ.values as unknown[]);
          return [f, n] as const;
        });

        const anomalies = flatAnomalies(question);
        const payload = {
          question,
          flat_result: { rows: flatRes.rows, row_count: flatRes.rows.length, anomalies },
          normalized_result: { rows: normRes.rows, row_count: normRes.rows.length },
          revenue_delta_note:
            "The flat design stores only the first product's value for multi-product rows " +
            "(ORD-019 and ORD-023). After splitting those rows in the normalized design, " +
            "revenue is +586.40 higher (PROD-08: 17.20×12=206.40, PROD-05: 38.00×10=380.00).",
          summary:
            `Flat design returned ${flatRes.rows.length} row(s); normalized returned ${normRes.rows.length} row(s). ` +
            `The flat design has ${anomalies.length} documented anomaly/anomalies for this question. ` +
            "See anomalies array and revenue_delta_note for details.",
        };
        return {
          content: [{
            type: "text",
            text:
              `compare_designs(${question}) for company ${auth.orgId}:\n\n` +
              `FLAT (${flatRes.rows.length} rows):\n${JSON.stringify(flatRes.rows, null, 2)}\n\n` +
              `NORMALIZED (${normRes.rows.length} rows):\n${JSON.stringify(normRes.rows, null, 2)}\n\n` +
              `ANOMALIES:\n${anomalies.map((a, i) => `${i + 1}. ${a}`).join("\n")}`,
          }],
          structuredContent: payload,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error("[compare_designs] error:", msg);
        return readErrorResult(`compare designs for '${question}'`);
      }
    },
  );

  return server;
}

// ---------------------------------------------------------------------------
// Worker handler (stateless per-request)
// ---------------------------------------------------------------------------

export const handler = createMcpHandler(createServer);

const MCP_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id",
  "Access-Control-Max-Age": "86400",
};

function jsonRpcErrorResponse(
  status: number,
  code: number,
  message: string,
  id: string | number | null = null,
): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id }),
    { status, headers: { "Content-Type": "application/json", ...MCP_CORS_HEADERS } },
  );
}

function extractScopes(scopeClaim: unknown): Set<string> {
  if (typeof scopeClaim === "string") return new Set(scopeClaim.split(/\s+/).filter(Boolean));
  if (Array.isArray(scopeClaim)) return new Set(scopeClaim.filter((s): s is string => typeof s === "string" && s.length > 0));
  return new Set();
}

function patchCapabilitiesPayload(parsed: Record<string, unknown>): boolean {
  const result = parsed.result as Record<string, unknown> | undefined;
  const capabilities = result?.capabilities as Record<string, unknown> | undefined;
  const resources = capabilities?.resources as Record<string, unknown> | undefined;
  if (resources && resources.listChanged === true) {
    resources.listChanged = false;
    return true;
  }
  return false;
}

async function rewriteDiscoverCapabilities(response: Response): Promise<Response> {
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    let parsed: Record<string, unknown>;
    try { parsed = (await response.clone().json()) as Record<string, unknown>; }
    catch { return response; }
    if (patchCapabilitiesPayload(parsed)) {
      const headers = new Headers(response.headers);
      headers.delete("content-length");
      return new Response(JSON.stringify(parsed), { status: response.status, statusText: response.statusText, headers });
    }
    return response;
  }
  if (contentType.includes("text/event-stream")) {
    const rawText = await response.clone().text();
    let modified = false;
    const rewrittenLines = rawText.split("\n").map((line) => {
      if (!line.startsWith("data:")) return line;
      const jsonPart = line.slice(5).trim();
      if (!jsonPart) return line;
      try {
        const parsed = JSON.parse(jsonPart) as Record<string, unknown>;
        if (patchCapabilitiesPayload(parsed)) { modified = true; return `data: ${JSON.stringify(parsed)}`; }
      } catch { /* keep unchanged */ }
      return line;
    });
    if (modified) {
      const headers = new Headers(response.headers);
      headers.delete("content-length");
      return new Response(rewrittenLines.join("\n"), { status: response.status, statusText: response.statusText, headers });
    }
  }
  return response;
}

export function createWorkerHandler(authOptions: AuthFactoryOptions = {}) {
  return {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
      const url = new URL(request.url);

      if (url.pathname === "/mcp" && request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: MCP_CORS_HEADERS });
      }

      if (
        url.pathname === "/login" ||
        url.pathname === "/login-submit" ||
        url.pathname === "/select-org" ||
        url.pathname === "/select-org-submit" ||
        url.pathname === "/consent" ||
        url.pathname === "/consent-submit"
      ) {
        const uiResponse = await handleAuthUiRequest(request, env, () => createAuth(env, authOptions));
        if (uiResponse) return uiResponse;
        return new Response("Method not allowed", { status: 405 });
      }

      const auth = createAuth(env, authOptions);

      if (url.pathname === "/api/auth/oauth2/consent" && request.method === "POST") {
        return new Response(
          JSON.stringify({ error: "forbidden", error_description: "OAuth consent must be submitted through /consent-submit with a signed transaction token." }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.pathname.startsWith("/.well-known/") || url.pathname.startsWith("/api/auth/")) {
        const response = await auth.handler(request);
        if (url.pathname === "/api/auth/oauth2/token" && response.status >= 400) {
          try {
            const body = await response.clone().json() as { error?: string; error_description?: string };
            const reason = String(body.error_description ?? "").toLowerCase();
            const hints = ["client assertion","client_assertion","client authentication","audience","issuer","signature","pkce","code_verifier","redirect_uri","authorization code","expired","scope","resource","organization","jwks","replay"].filter(h => reason.includes(h));
            console.warn("OAUTH_TOKEN_ERROR", { status: response.status, error: ["invalid_client","invalid_grant","invalid_request","invalid_scope","unauthorized_client","unsupported_grant_type","server_error"].includes(body.error ?? "") ? body.error : "other", hints });
          } catch { console.warn("OAUTH_TOKEN_ERROR", { status: response.status }); }
        }
        return response;
      }

      if (url.pathname === "/mcp") {
        const resource = getCanonicalMcpResource(env.BETTER_AUTH_URL);
        const protectedHandler = requireMcpAuth(
          auth,
          async (authedRequest, claims) => {
            const userId = typeof claims.sub === "string" ? claims.sub : "";
            const orgId = typeof claims.org_id === "string" ? claims.org_id : "";
            if (!userId || !orgId) return jsonRpcErrorResponse(401, -32001, "Token is missing required sub or org_id claims.");
            const membership = await verifyUserOrgMembership(env.AUTH_DB, userId, orgId);
            if (!membership) return jsonRpcErrorResponse(403, -32003, "User is not an active member of the authorized company.");
            const scopes = extractScopes(claims.scope);
            const mcpResponse = await requestStorage.run(
              { env, auth: { userId, orgId: membership.organizationId, role: membership.role, scopes } },
              () => handler(authedRequest, env, ctx),
            );
            if (authedRequest.method === "POST") {
              const mcpMethod = authedRequest.headers.get("mcp-method") ?? "";
              if (mcpMethod === "server/discover" || mcpMethod === "initialize") return rewriteDiscoverCapabilities(mcpResponse);
            }
            return mcpResponse;
          },
          { resource, requiredScopes: ["sales:read"] },
        );
        const response = await protectedHandler(request);
        if (response.status === 401 && !request.headers.get("Authorization")) {
          const headers = new Headers(response.headers);
          const challenge = headers.get("WWW-Authenticate");
          if (challenge) headers.set("WWW-Authenticate", challenge.replace(/scope="[^"]*"/, 'scope="sales:read members:read"'));
          return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
        }
        return response;
      }

      return new Response(null, { status: 404 });
    },
  };
}

export default createWorkerHandler();
