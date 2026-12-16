import { acceptedContent, CLIENT_CAPABILITIES_META_KEY, createRequestStateCodec, inputRequired, PROTOCOL_VERSION_META_KEY, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "./tenant";
import { getUserStateStub } from "./user-state";

export const confirmationFields = {
  confirmation_mode: z.literal("two_call").optional(),
  confirmation_token: z.string().max(1024).optional(),
  confirmation: z.string().max(128).optional(),
};

const answerSchema = z.object({ confirmation: z.string().min(1).max(128) }).strict();
const formCapability = z.object({
  [PROTOCOL_VERSION_META_KEY]: z.literal("2026-07-28"),
  [CLIENT_CAPABILITIES_META_KEY]: z.object({ elicitation: z.object({ form: z.object({}).optional() }) }),
});
const urlCapability = z.object({
  [PROTOCOL_VERSION_META_KEY]: z.literal("2026-07-28"),
  [CLIENT_CAPABILITIES_META_KEY]: z.object({ elicitation: z.object({ url: z.object({}).optional() }) }),
});

export function supportsUrlElicitation(ctx: ServerContext): boolean {
  return urlCapability.safeParse(ctx.mcpReq.envelope).success;
}

export async function mintCheckoutElicitationState(
  env: Env,
  principal: Principal,
  ctx: ServerContext,
  sessionId: string,
  planId: string,
): Promise<string> {
  const digestBytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(["upgrade_plan", sessionId, planId])),
  );
  const digest = Array.from(new Uint8Array(digestBytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return codec(env, principal).mint({ nonce: crypto.randomUUID(), issuedAt: Date.now(), digest }, ctx);
}

export async function verifyCheckoutElicitationReturn(
  env: Env,
  principal: Principal,
  ctx: ServerContext,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const state = ctx.mcpReq.requestState<Approval>();
  if (!state) return { ok: false, message: "Missing checkout elicitation state." };
  const consumed = await getUserStateStub(env, principal).consumeConfirmation(
    state.nonce,
    state.issuedAt + ttlSeconds * 1000,
  );
  if (!consumed) {
    return { ok: false, message: "Checkout elicitation state expired or was already used." };
  }
  return { ok: true };
}
type Principal = Pick<TenantContext, "orgId" | "userId">;
type Approval = { nonce: string; issuedAt: number; digest: string };
const ttlSeconds = 180;

function codec(env: Env, principal: Principal) {
  const key = (env as Env & { CONFIRMATION_SECRET?: string }).CONFIRMATION_SECRET;
  if (!key || key.length < 32) throw new Error("Confirmation signing is unavailable.");
  return createRequestStateCodec<Approval>({
    key,
    ttlSeconds,
    bind: () => JSON.stringify([principal.orgId, principal.userId]),
  });
}

export function verifyConfirmationState(env: Env, principal: Principal, state: string, ctx: ServerContext) {
  return codec(env, principal).verify(state, ctx);
}

function refusal(message: string) {
  return { isError: true as const, content: [{ type: "text" as const, text: message }] };
}

export async function requireConfirmation(
  env: Env,
  principal: Principal,
  ctx: ServerContext,
  tool: string,
  args: readonly unknown[],
  summary: string,
  expected: string,
  fallback: { confirmation_mode?: "two_call"; confirmation_token?: string; confirmation?: string },
) {
  const digestBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([tool, args])));
  const digest = Array.from(new Uint8Array(digestBytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const stateCodec = codec(env, principal);
  let approval = ctx.mcpReq.requestState<Approval>();
  const responses = ctx.mcpReq.inputResponses;
  if (fallback.confirmation_token !== undefined) {
    if (approval || responses || fallback.confirmation !== expected) return refusal("Confirmation refused.");
    try {
      approval = await stateCodec.verify(fallback.confirmation_token, ctx);
    } catch {
      return refusal("Confirmation is invalid or expired. Start a new confirmation.");
    }
  } else if (approval || responses || fallback.confirmation !== undefined) {
    if (!approval || acceptedContent(responses, "confirm", answerSchema)?.confirmation !== expected) {
      return refusal("Confirmation refused.");
    }
  } else {
    const state = await stateCodec.mint({ nonce: crypto.randomUUID(), issuedAt: Date.now(), digest }, ctx);
    const message = `${summary} Type ${expected} to confirm.`;
    if (fallback.confirmation_mode !== "two_call" && formCapability.safeParse(ctx.mcpReq.envelope).success) {
      return inputRequired({ requestState: state, inputRequests: {
        confirm: inputRequired.elicit({ message, requestedSchema: {
          type: "object", properties: { confirmation: { type: "string", title: "Confirmation" } },
          required: ["confirmation"],
        } }),
      } });
    }
    return refusal(`${message} Ask the user for the confirmation text, then call the same tool with the same arguments, confirmation, and confirmation_token: ${state}`);
  }
  if (approval.digest !== digest || !await getUserStateStub(env, principal).consumeConfirmation(
    approval.nonce, approval.issuedAt + ttlSeconds * 1000,
  )) return refusal("Confirmation changed, expired, or was already used. Start a new confirmation.");
  return undefined;
}
