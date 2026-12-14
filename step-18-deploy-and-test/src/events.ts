import type { Client } from "pg";
import { isInputRequiredResult, ProtocolError, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenantContext } from "./db";
import { isAdminRole, verifyUserOrgMembership } from "./auth";
import { createTenantEnvelope, tenantObjectName, type TenantContext } from "./tenant";
import { validateWebhookUrl, webhookSecret } from "./event-webhook";
import { confirmationFields, requireConfirmation } from "./confirmation";

const orderCreated = z.object({
  name: z.literal("order.created"),
  data: z.object({ order_id: z.string(), total: z.string(), customer_name: z.string() }),
});

const thresholdReached = z.object({
  name: z.literal("sales.threshold_reached"),
  data: z.object({ month: z.string(), total: z.string(), threshold: z.string() }),
});

const occurrenceFields = { eventId: z.uuid(), timestamp: z.iso.datetime() };
export const RecentEventsOutput = z.object({
  events: z.array(z.discriminatedUnion("name", [
    orderCreated.extend(occurrenceFields),
    thresholdReached.extend(occurrenceFields),
  ])),
});

export async function recordOrderEvents(
  client: Client,
  auth: TenantContext,
  order: { orderId: string; orderDate: string; customerName: string },
) {
  const { orgId, userId, requestId } = createTenantEnvelope(auth);
  const parameters = [orgId, userId, requestId, order.orderId, order.orderDate, order.customerName];
  const { rows } = await client.query<{ eventId: string }>(
    `WITH monthly_sales AS (
       SELECT coalesce(sum(i.quantity * i.unit_price), 0) AS total,
              coalesce(sum(i.quantity * i.unit_price) FILTER (WHERE o.order_id = $4), 0) AS order_total
       FROM sales.orders o
       JOIN sales.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
       WHERE o.org_id = $1
         AND o.order_date >= date_trunc('month', $5::date)
         AND o.order_date < date_trunc('month', $5::date) + interval '1 month'
     ), totals AS (
       SELECT monthly_sales.*, coalesce(s.sales_threshold, 1000.00) AS threshold
       FROM monthly_sales LEFT JOIN sales.company_settings s ON s.org_id = $1
     )
     INSERT INTO sales.event_outbox (org_id, user_id, request_id, name, dedup_key, data)
     SELECT $1::text, $2::text, $3::uuid, 'order.created', $4::text,
       jsonb_build_object('order_id', $4::text, 'total', order_total::text, 'customer_name', $6::text)
     FROM totals
     UNION ALL
     SELECT $1::text, $2::text, $3::uuid, 'sales.threshold_reached', to_char($5::date, 'YYYY-MM'),
       jsonb_build_object('month', to_char($5::date, 'YYYY-MM'), 'total', total::text,
                          'threshold', threshold::text)
     FROM totals
     WHERE threshold > 0 AND total >= threshold AND total - order_total < threshold
     ON CONFLICT (org_id, name, dedup_key) DO NOTHING
    RETURNING event_id AS "eventId"`,
    parameters,
  );
  return rows.map(({ eventId }) => ({ orgId, userId, requestId, eventId }));
}

export async function readRecentEvents(client: Client, orgId: string, limit: number) {
  const { rows } = await client.query(
    `SELECT event_id AS "eventId", name, occurred_at AS timestamp, data
     FROM sales.event_outbox WHERE org_id = $1 ORDER BY sequence DESC LIMIT $2`,
    [orgId, limit],
  );
  return RecentEventsOutput.parse({
    events: rows.map((row) => ({ ...row, timestamp: row.timestamp.toISOString() })),
  });
}

const eventName = z.enum(["order.created", "sales.threshold_reached"]);
const subscriptionArguments = z.strictObject({});
const pollInput = z.object({
  name: eventName,
  arguments: subscriptionArguments.optional(),
  cursor: z.string().max(200).nullable().default(null),
  maxEvents: z.number().int().positive().optional(),
  maxAgeMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
});

export function attachStockroomEvents(
  server: McpServer,
  env: Env,
  auth: TenantContext,
) {
  server.server.registerCapabilities({ extensions: { "io.modelcontextprotocol/events": {} } });
  const requireReadScope = () => {
    if (!auth.scopes.has("sales:read")) throw new ProtocolError(-32024, "Missing sales:read scope.");
  };
  server.server.setRequestHandler("events/list", { params: z.object({}) }, () => {
    requireReadScope();
    return {
      resultType: "complete",
      events: [orderCreated, thresholdReached].map(({ shape }) => ({
        name: shape.name.value,
        inputSchema: z.toJSONSchema(subscriptionArguments),
        payloadSchema: z.toJSONSchema(shape.data),
        delivery: ["poll", "push", "webhook"],
      })),
    };
  });
  const poll = async (input: z.infer<typeof pollInput>) => {
    requireReadScope();
    return forTenantContext(env, auth, async (client) => {
      const limit = Math.min(input.maxEvents ?? 25, 50);
      const scope = [auth.orgId, input.name];
      const cursor = input.cursor === "0" ? "0" : null;
      const previous = z.uuid().safeParse(input.cursor);
      const previousEvent = previous.success
        ? (await client.query<{ sequence: string }>(
            `SELECT sequence FROM sales.event_outbox
             WHERE org_id = $1 AND name = $2 AND event_id = $3`,
            [...scope, previous.data],
          )).rows[0]
        : undefined;
      const sequence = previousEvent?.sequence ?? cursor;
      if (sequence === null) {
        const latest = await client.query<{ event_id: string }>(
          `SELECT event_id FROM sales.event_outbox
           WHERE org_id = $1 AND name = $2 ORDER BY sequence DESC LIMIT 1`,
          scope,
        );
        return {
          resultType: "complete",
          events: [],
          cursor: latest.rows[0]?.event_id ?? "0",
          truncated: input.cursor !== null,
          hasMore: false,
          nextPollMs: 30_000,
        };
      }
      const page = await client.query<{ eventId: string; name: string; timestamp: Date; data: unknown }>(
        `SELECT event_id AS "eventId", name, occurred_at AS timestamp, data
         FROM sales.event_outbox WHERE org_id = $1 AND name = $2 AND sequence > $3
         ORDER BY sequence LIMIT $4`,
        [...scope, sequence, limit + 1],
      );
      const cutoff = Date.now() - (input.maxAgeMs ?? Infinity);
      const checked = page.rows.slice(0, limit);
      const events = checked.filter((row) => row.timestamp.getTime() >= cutoff);
      return {
        resultType: "complete",
        ...RecentEventsOutput.parse({
          events: events.map((row) => ({ ...row, timestamp: row.timestamp.toISOString() })),
        }),
        cursor: checked.at(-1)?.eventId ?? input.cursor,
        truncated: events.length !== checked.length,
        hasMore: page.rows.length > limit,
        nextPollMs: 30_000,
      };
    });
  };
  server.server.setRequestHandler("events/poll", { params: pollInput }, poll);

  const webhookKey = pollInput.pick({ name: true, arguments: true }).extend({
    delivery: z.object({ url: z.string().max(2048) }),
  });
  async function identify(input: z.infer<typeof webhookKey>) {
    let url: string;
    try {
      url = validateWebhookUrl(input.delivery.url).href;
    } catch {
      throw new ProtocolError(-32602, "Invalid HTTPS webhook endpoint.");
    }
    const bytes = new TextEncoder().encode(JSON.stringify([auth.orgId, auth.userId, url, input.name, {}]));
    const id = `sub_${Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    return { id, url };
  }
  const webhookInput = webhookKey.extend({
    delivery: webhookKey.shape.delivery.extend({ mode: z.literal("webhook"), secret: webhookSecret }),
    cursor: pollInput.shape.cursor,
    maxAgeMs: pollInput.shape.maxAgeMs,
    ttlMs: z.number().int().positive().nullable().optional(),
    ...confirmationFields,
  });
  const companyEvents = () => env.COMPANY_EVENTS.getByName(tenantObjectName(auth, "org"));
  server.server.setRequestHandler("events/subscribe", { params: webhookInput.strict() }, async (input, ctx) => {
    requireReadScope();
    if (!isAdminRole(auth.role) || !auth.scopes.has("sales:write")) {
      throw new ProtocolError(-32024, "Webhook subscription requires a company admin and sales:write scope.");
    }
    const { id, url } = await identify(input);
    const approval = await requireConfirmation(env, auth, ctx, "events/subscribe",
      [id, input.delivery.secret, input.cursor, input.maxAgeMs, input.ttlMs],
      `Send company ${input.name} events to ${new URL(url).origin}.`, "SUBSCRIBE", input);
    if (approval) {
      if (isInputRequiredResult(approval)) return approval;
      const content = approval.content[0];
      throw new ProtocolError(-32602, content?.type === "text" ? content.text : "Confirmation refused.");
    }
    const initial = await forTenantContext(env, auth, async (client) => {
      if (input.cursor === "0") return { sequence: "0", cursor: "0", truncated: false };
      const cursorId = z.uuid().safeParse(input.cursor);
      if (cursorId.success) {
        const match = await client.query<{ sequence: string }>(
          "SELECT sequence FROM sales.event_outbox WHERE org_id = $1 AND name = $2 AND event_id = $3",
          [auth.orgId, input.name, cursorId.data],
        );
        if (match.rows[0]) return { sequence: match.rows[0].sequence, cursor: cursorId.data, truncated: false };
      }
      const head = await client.query<{ sequence: string; event_id: string }>(
        "SELECT sequence, event_id FROM sales.event_outbox WHERE org_id = $1 AND name = $2 ORDER BY sequence DESC LIMIT 1",
        [auth.orgId, input.name],
      );
      return {
        sequence: head.rows[0]?.sequence ?? "0",
        cursor: head.rows[0]?.event_id ?? "0",
        truncated: input.cursor !== null,
      };
    });
    const expires = Date.now() + Math.min(input.ttlMs ?? 3_600_000, 86_400_000);
    const cutoff = input.maxAgeMs === undefined ? 0 : Date.now() - input.maxAgeMs;
    try {
      const result = await companyEvents().subscribe({
        id, url, secret: input.delivery.secret, orgId: auth.orgId, userId: auth.userId,
        name: input.name, expires, cutoff, sequence: initial.sequence, cursor: initial.cursor,
      });
      return {
        resultType: "complete", id, refreshBefore: new Date(expires).toISOString(),
        cursor: result.cursor, truncated: !result.active && initial.truncated,
      };
    } catch {
      throw new ProtocolError(-32027, "CallbackEndpointError", { reason: "challenge_failed" });
    }
  });
  server.server.setRequestHandler("events/unsubscribe", { params: webhookKey.extend(confirmationFields).strict() }, async (input, ctx) => {
    requireReadScope();
    const { id, url } = await identify(input);
    const approval = await requireConfirmation(env, auth, ctx, "events/unsubscribe", [id],
      `Stop delivering ${input.name} events to ${new URL(url).origin}.`, "UNSUBSCRIBE", input);
    if (approval) {
      if (isInputRequiredResult(approval)) return approval;
      const content = approval.content[0];
      throw new ProtocolError(-32602, content?.type === "text" ? content.text : "Confirmation refused.");
    }
    if (!await companyEvents().unsubscribe({ orgId: auth.orgId, userId: auth.userId }, id)) {
      throw new ProtocolError(-32023, "Subscription not found.");
    }
    return { resultType: "complete" };
  });

  const streamInput = pollInput.extend({ heartbeatMs: z.number().int().positive().optional() });
  server.server.setRequestHandler("events/stream", { params: streamInput }, async (input, ctx) => {
    requireReadScope();
    const request = ctx.mcpReq;
    const meta = { "io.modelcontextprotocol/subscriptionId": request.id };
    const notify = (method: string, params: Record<string, unknown>) =>
      request.notify({ method: `notifications/events/${method}`, params: { ...params, _meta: meta } });
    const heartbeatMs = Math.max(1000, Math.min(input.heartbeatMs ?? 30_000, 30_000));
    let cursor = input.cursor;
    let active = false;
    while (!request.signal.aborted) {
      if (!(await verifyUserOrgMembership(env.AUTH_DB, auth.userId, auth.orgId))) {
        const error = { code: -32024, message: "Forbidden" };
        if (!active) throw new ProtocolError(error.code, error.message);
        await notify("terminated", { error });
        break;
      }
      const page = await poll({ ...input, cursor, maxEvents: 1 });
      if (!active || page.truncated) {
        await notify("active", {
          cursor: page.events.length ? cursor : page.cursor,
          truncated: page.truncated,
          heartbeatMs,
        });
        active = true;
      }
      const event = page.events[0];
      cursor = page.cursor;
      if (event) await notify("event", { ...event, cursor });
      else await notify("heartbeat", { cursor });
      if (!page.hasMore) {
        await new Promise<void>((resolve) => {
          const finished = () => {
            clearTimeout(timer);
            request.signal.removeEventListener("abort", finished);
            resolve();
          };
          const timer = setTimeout(finished, heartbeatMs);
          request.signal.addEventListener("abort", finished, { once: true });
          if (request.signal.aborted) finished();
        });
      }
    }
    return { resultType: "complete", _meta: meta };
  });
}
