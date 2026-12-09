import { connect } from "cloudflare:sockets";
import { timingSafeEqual } from "node:crypto";
import { isIPv4 } from "node:net";
import { z } from "zod";

const encoder = new TextEncoder();
const dnsResponse = z.object({
  Status: z.literal(0),
  Answer: z.array(z.object({ type: z.number(), data: z.string() })).optional(),
});

export const webhookSecret = z.string().regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/).refine((value) => {
  try {
    const bytes = atob(value.slice(6)).length;
    return bytes >= 24 && bytes <= 64;
  } catch {
    return false;
  }
});

export function validateWebhookUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash
      || !/^[a-z0-9.-]+\.[a-z0-9-]+$/i.test(url.hostname)
      || /(?:^|\.)(localhost|local|internal|home\.arpa)$/i.test(url.hostname)) {
    throw new Error("Invalid webhook endpoint");
  }
  return url;
}

function isPublicIPv4(address: string) {
  if (!isIPv4(address)) return false;
  const [a, b, c] = address.split(".").map(Number);
  return a !== 0 && a !== 10 && a !== 127 && a !== 169 && a !== 224 && a < 224
    && !(a === 100 && b >= 64 && b <= 127)
    && !(a === 172 && b >= 16 && b <= 31)
    && !(a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99)))
    && !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
    && !(a === 203 && b === 0 && c === 113);
}

async function resolvePublicIPv4(hostname: string) {
  const resolver = new URL("https://cloudflare-dns.com/dns-query");
  resolver.search = new URLSearchParams({ name: hostname, type: "A" }).toString();
  const response = await fetch(resolver, {
    headers: { Accept: "application/dns-json" },
    redirect: "error",
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw new Error("DNS resolution failed");
  const answers = dnsResponse.parse(await response.json()).Answer ?? [];
  const addresses = answers.filter((answer) => answer.type === 1).map((answer) => answer.data);
  if (!addresses.length || addresses.some((address) => !isPublicIPv4(address))) {
    throw new Error("Webhook endpoint has no validated public IPv4 address");
  }
  return addresses[0]!;
}

export async function sendSignedWebhook(
  subscription: { id: string; url: string; secret: string },
  id: string,
  body: object,
  challenge?: string,
) {
  const { hostname, pathname, search } = validateWebhookUrl(subscription.url);
  const ip = await resolvePublicIPv4(hostname);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const payload = JSON.stringify(body);
  const key = await crypto.subtle.importKey(
    "raw", Uint8Array.from(atob(subscription.secret.slice(6)), (char) => char.charCodeAt(0)),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${id}.${timestamp}.${payload}`));
  const socket = connect({ hostname: ip, port: 443 }, { secureTransport: "starttls", allowHalfOpen: false });
  let tls: ReturnType<typeof connect> | undefined;
  const close = () => { void (tls ?? socket).close().catch(() => {}); };
  const timer = setTimeout(close, 5000);
  try {
    await socket.opened;
    tls = socket.startTls({ expectedServerHostname: hostname });
    await tls.opened;
    const writer = tls.writable.getWriter();
    await writer.write(encoder.encode([
      `POST ${pathname}${search} HTTP/1.1`,
      `Host: ${hostname}`,
      "Connection: close",
      "Content-Type: application/json",
      `Content-Length: ${encoder.encode(payload).length}`,
      `Webhook-Id: ${id}`,
      `Webhook-Timestamp: ${timestamp}`,
      `Webhook-Signature: v1,${btoa(String.fromCharCode(...new Uint8Array(signature)))}`,
      `X-MCP-Subscription-Id: ${subscription.id}`,
      "", payload,
    ].join("\r\n")));
    writer.releaseLock();

    const reader = tls.readable.getReader();
    const decoder = new TextDecoder();
    let raw = "";
    while (raw.length < 16_384) {
      const { value, done } = await reader.read();
      if (done) break;
      raw += decoder.decode(value, { stream: true });
      if (!challenge && raw.includes("\r\n\r\n")) break;
    }
    const split = raw.indexOf("\r\n\r\n");
    if (split < 0 || split > 16_384 || !/^HTTP\/1\.[01] 2\d\d(?: |\r)/.test(raw)) {
      throw new Error("Webhook did not acknowledge delivery");
    }
    if (challenge) {
      let content = raw.slice(split + 4);
      if (/\r\ntransfer-encoding:\s*chunked/i.test(raw.slice(0, split))) {
        const parts: string[] = [];
        while (content) {
          const newline = content.indexOf("\r\n");
          if (newline < 0) throw new Error("Invalid verification response");
          const length = Number.parseInt(content.slice(0, newline), 16);
          if (length === 0) break;
          if (!Number.isSafeInteger(length) || length > content.length - newline - 2) {
            throw new Error("Invalid verification response");
          }
          parts.push(content.slice(newline + 2, newline + 2 + length));
          content = content.slice(newline + 4 + length);
        }
        content = parts.join("");
      }
      const echoed = z.object({ challenge: z.string() }).parse(JSON.parse(content)).challenge;
      if (echoed.length !== challenge.length
          || !timingSafeEqual(encoder.encode(echoed), encoder.encode(challenge))) {
        throw new Error("Webhook verification failed");
      }
    }
  } finally {
    clearTimeout(timer);
    close();
  }
}
