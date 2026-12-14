import { backgroundSpan, currentTraceparent, producerTrace } from "./telemetry";
import { DurableObject, tracing } from "cloudflare:workers";
import { z } from "zod";
import { forTenant, forTenantContext, readTenantRouting, resolveTenantRouting, selectHyperdriveForTenant } from "./db";
type TenantClient = Parameters<Parameters<typeof forTenant>[2]>[0];
import { RecentEventsOutput } from "./events";
import { tenantObjectName } from "./tenant";
import { isAdminRole, verifyUserOrgMembership } from "./auth";
import { sendSignedWebhook } from "./event-webhook";

const dispatchMessage = z.object({
  traceparent: producerTrace.optional(),
  orgId: z.string().min(1).max(128),
  userId: z.string().min(1).max(128),
  requestId: z.uuid(),
  eventId: z.uuid(),
}).strict();
type DispatchMessage = z.infer<typeof dispatchMessage>;
type Occurrence = z.infer<typeof RecentEventsOutput>["events"][number];
export interface WebhookSubscription {
  id: string;
  url: string;
  secret: string;
  orgId: string;
  userId: string;
  name: Occurrence["name"];
  expires: number;
  sequence: string;
  cursor: string;
  cutoff: number;
}

export class CompanyEvents extends DurableObject<Env> {
  async subscribe(subscription: WebhookSubscription) {
    this.checkTenant(subscription);
    if (!await this.canDeliver(subscription)) throw new Error("Webhook subscription is forbidden.");
    const key = `subscription:${subscription.id}`;
    const current = await this.ctx.storage.get<WebhookSubscription>(key);
    if (!current || current.expires <= Date.now() || current.secret !== subscription.secret) {
      const challenge = crypto.randomUUID();
      await sendSignedWebhook(subscription, `msg_verification_${crypto.randomUUID()}`,
        { type: "verification", challenge }, challenge);
    }
    const result = await this.ctx.storage.transaction(async (txn) => {
      const saved = await txn.get<WebhookSubscription>(key);
      const active = saved && saved.expires > Date.now();
      const next = active ? {
        ...subscription, cursor: saved.cursor, sequence: saved.sequence, cutoff: saved.cutoff,
      } : subscription;
      await txn.put(key, next);
      return { cursor: next.cursor, active };
    });
    await this.ctx.storage.setAlarm(Date.now() + 1000);
    return result;
  }

  async unsubscribe(owner: { orgId: string; userId: string }, id: string) {
    this.checkTenant(owner);
    return this.ctx.storage.transaction(async (txn) => {
      const key = `subscription:${id}`;
      const current = await txn.get<WebhookSubscription>(key);
      return current?.userId === owner.userId && await txn.delete(key);
    });
  }

  private checkTenant(owner: { orgId: string; userId: string }) {
    if (this.ctx.id.name !== tenantObjectName(owner, "org")) throw new Error("Event routing mismatch");
  }

  private async canDeliver(subscription: WebhookSubscription) {
    const member = await verifyUserOrgMembership(this.env.AUTH_DB, subscription.userId, subscription.orgId);
    return member !== null && isAdminRole(member.role);
  }

  async alarm() {
    const subscriptions = await this.ctx.storage.list<WebhookSubscription>({ prefix: "subscription:" });
    if (subscriptions.size) await this.ctx.storage.setAlarm(Date.now() + 120_000);
    for (const subscription of subscriptions.values()) {
      try {
        await this.deliver(subscription);
      } catch {
        console.error("Stockroom webhook will retry", { orgId: subscription.orgId });
      }
    }
  }

  private async deliver(subscription: WebhookSubscription) {
    this.checkTenant(subscription);
    const key = `subscription:${subscription.id}`;
    if (subscription.expires <= Date.now()
        || !await this.canDeliver(subscription)) {
      await this.unsubscribe(subscription, subscription.id);
      return;
    }
    const rows = await forTenant(this.env.HYPERDRIVE, subscription.orgId, async (client) => {
      const route = await readTenantRouting(client, subscription.orgId);
      const hyperdrive = selectHyperdriveForTenant(this.env, route);
      return hyperdrive === this.env.HYPERDRIVE
        ? readSubscriptionEvents(client, subscription)
        : forTenant(hyperdrive, subscription.orgId, (dedicated) => readSubscriptionEvents(dedicated, subscription));
    });
    for (const row of rows) {
      const current = await this.ctx.storage.get<WebhookSubscription>(key);
      if (!current || current.secret !== subscription.secret || current.expires <= Date.now()) return;
      if (!await this.canDeliver(subscription)) {
        await this.unsubscribe(subscription, subscription.id);
        return;
      }
      if (row.timestamp.getTime() >= subscription.cutoff) {
        const [event] = RecentEventsOutput.parse({
          events: [{ ...row, timestamp: row.timestamp.toISOString() }],
        }).events;
        await sendSignedWebhook(current, row.eventId, { ...event, cursor: row.eventId });
      } else {
        await sendSignedWebhook(current, `msg_gap_${row.eventId}`, { type: "gap", cursor: row.eventId });
      }
      await this.ctx.storage.transaction(async (txn) => {
        const latest = await txn.get<WebhookSubscription>(key);
        if (latest && BigInt(latest.sequence) < BigInt(row.sequence)) {
          await txn.put(key, { ...latest, cursor: row.eventId, sequence: row.sequence });
        }
      });
    }
  }

  async publish(message: DispatchMessage, event: Occurrence) {
    this.checkTenant(message);
    if (message.eventId !== event.eventId) throw new Error("Event routing mismatch");
    await this.ctx.storage.transaction(async (txn) => {
      const key = `event:${event.eventId}`;
      if (await txn.get(key)) return;
      await txn.put(key, true);
      if (event.name === "sales.threshold_reached") {
        await txn.put(`threshold:${event.data.month}`, event);
      }
    });
    const nextAlarm = await this.ctx.storage.getAlarm();
    if (nextAlarm === null || nextAlarm > Date.now() + 1000) {
      await this.ctx.storage.setAlarm(Date.now() + 1000);
    }
  }
}

async function readSubscriptionEvents(client: TenantClient, subscription: WebhookSubscription) {
  return (await client.query<{
    sequence: string; eventId: string; name: string; timestamp: Date; data: unknown;
  }>(
    `SELECT sequence, event_id AS "eventId", name, occurred_at AS timestamp, data
     FROM sales.event_outbox WHERE org_id = $1 AND name = $2 AND sequence > $3
     ORDER BY sequence LIMIT 10`,
    [subscription.orgId, subscription.name, subscription.sequence],
  )).rows;
}

async function readPendingEvents(client: TenantClient, orgId: string) {
  const { rows } = await client.query<DispatchMessage>(
    `SELECT org_id AS "orgId", user_id AS "userId", request_id AS "requestId", event_id AS "eventId"
     FROM sales.event_outbox WHERE org_id = $1 AND dispatched_at IS NULL
     ORDER BY sequence LIMIT 50`,
    [orgId],
  );
  return rows;
}

export async function schedulePendingEvents(env: Env) {
  // Log this service identity at the start of every run so the audit trail shows
  // who initiated the work — no person is behind a cron, so the actor is explicit.
  console.info(JSON.stringify({
    event: "service.scheduled_run",
    actor: "service:event-dispatch",
    scope: "tenant_routing:read event_outbox_envelopes:read events_queue:send",
    time: new Date().toISOString(),
  }));
  const companies = await env.AUTH_DB.prepare("SELECT id FROM organization").all<{ id: string }>();
  for (const company of companies.results) {
    try {
      const pending = await forTenant(env.HYPERDRIVE, company.id, async (client) => {
        const route = await readTenantRouting(client, company.id);
        const hyperdrive = selectHyperdriveForTenant(env, route);
        return hyperdrive === env.HYPERDRIVE
          ? readPendingEvents(client, company.id)
          : forTenant(hyperdrive, company.id, (dedicated) => readPendingEvents(dedicated, company.id), "event-dispatch");
      }, "event-dispatch");
      if (pending.length) {
        await tracing.enterSpan("queue.events.send", () => {
          const traceparent = currentTraceparent();
          return env.EVENTS_QUEUE.sendBatch(pending.map((body) => ({ body: { ...body, traceparent } })));
        });
        console.info(JSON.stringify({
          event: "service.events_enqueued",
          actor: "service:event-dispatch",
          orgId: company.id,
          count: pending.length,
          time: new Date().toISOString(),
        }));
      }
    } catch {
      console.error("Unable to enqueue pending Stockroom events", { orgId: company.id, actor: "service:event-dispatch" });
    }
  }
}

export async function consumeEvents(env: Env, batch: MessageBatch<unknown>) {
  const parents = batch.messages.map(({ body }) =>
    body && typeof body === "object" && "traceparent" in body ? body.traceparent : undefined);
  return backgroundSpan("queue.events.consume", parents, () => dispatchEvents(env, batch));
}

async function dispatchEvents(env: Env, batch: MessageBatch<unknown>) {
  for (const message of batch.messages) {
    const parsed = dispatchMessage.safeParse(message.body);
    if (!parsed.success) {
      message.retry();
      continue;
    }
    try {
      const envelope = parsed.data;
      const routing = await resolveTenantRouting(env.HYPERDRIVE, envelope.orgId);
      const tenant = { ...envelope, ...routing };
      const event = await forTenantContext(env, tenant, async (client) => {
        const { rows } = await client.query<{
          eventId: string; name: string; timestamp: Date; data: unknown;
        }>(
          `SELECT event_id AS "eventId", name, occurred_at AS timestamp, data
           FROM sales.event_outbox WHERE org_id = $1 AND event_id = $2 AND user_id = $3
             AND request_id = $4 AND dispatched_at IS NULL`,
          [envelope.orgId, envelope.eventId, envelope.userId, envelope.requestId],
        );
        const row = rows[0];
        return row && RecentEventsOutput.parse({
          events: [{ ...row, timestamp: row.timestamp.toISOString() }],
        }).events[0];
      });
      if (event) {
        if (await verifyUserOrgMembership(env.AUTH_DB, envelope.userId, envelope.orgId)) {
          await env.COMPANY_EVENTS.getByName(tenantObjectName(envelope, "org")).publish(envelope, event);
        } else {
          console.info("Event dispatch refused", { actor: "service:event-dispatch", orgId: envelope.orgId, reason: "membership_removed" });
        }
        await forTenantContext(env, tenant, (client) => client.query(
          `UPDATE sales.event_outbox SET dispatched_at = clock_timestamp()
           WHERE org_id = $1 AND event_id = $2 AND dispatched_at IS NULL`,
          [envelope.orgId, envelope.eventId],
        ));
      }
      message.ack();
    } catch {
      message.retry();
    }
  }
}
