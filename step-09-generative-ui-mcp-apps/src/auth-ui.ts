import { type AppAuth, consentTxStorage, verifyUserOrgMembership } from "./auth";

async function getConsentHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
  const norm = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = norm + "=".repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function signConsentTx(
  secret: string,
  userId: string,
  orgId: string,
  oauthQuery: string,
): Promise<string> {
  const key = await getConsentHmacKey(secret);
  const msg = new TextEncoder().encode(`${userId}|${orgId}|${oauthQuery}`);
  const sig = await crypto.subtle.sign("HMAC", key, msg);
  return toBase64Url(new Uint8Array(sig));
}

export async function verifyConsentTx(
  secret: string,
  userId: string,
  orgId: string,
  oauthQuery: string,
  tx: string,
): Promise<boolean> {
  if (!tx) return false;
  try {
    const key = await getConsentHmacKey(secret);
    const msg = new TextEncoder().encode(`${userId}|${orgId}|${oauthQuery}`);
    const sig = fromBase64Url(tx);
    return await crypto.subtle.verify("HMAC", key, sig as BufferSource, msg);
  } catch {
    return false;
  }
}

function validateSameOriginPost(request: Request, url: URL): string | null {
  const origin = request.headers.get("origin");
  if (!origin || origin !== url.origin) {
    return null;
  }
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return null;
  }
  return origin;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'",
    },
  });
}

function renderLayout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} — Stockroom MCP</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; padding: 24px; display: flex; justify-content: center; align-items: flex-start; min-height: 100vh; background: #0f172a; color: #e2e8f0; }
    .card { width: 100%; max-width: 440px; background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 24px; box-shadow: 0 12px 32px rgba(0,0,0,0.35); }
    h1 { margin: 0 0 8px; font-size: 1.25rem; }
    p.sub { margin: 0 0 18px; color: #94a3b8; font-size: 0.92rem; line-height: 1.45; }
    .tabs { display: flex; gap: 8px; margin-bottom: 16px; }
    .tab { flex: 1; padding: 8px 12px; border-radius: 8px; border: 1px solid #334155; background: #0f172a; color: #cbd5e1; cursor: pointer; font-weight: 600; }
    .tab.active { background: #2563eb; border-color: #2563eb; color: #fff; }
    label { display: block; font-size: 0.85rem; margin-bottom: 6px; color: #cbd5e1; }
    input, select { width: 100%; box-sizing: border-box; padding: 10px 12px; margin-bottom: 14px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; font-size: 0.95rem; }
    button.primary { width: 100%; padding: 11px 14px; border: 0; border-radius: 8px; background: #2563eb; color: #fff; font-weight: 600; font-size: 0.95rem; cursor: pointer; }
    button.secondary { width: 100%; padding: 10px 14px; border: 1px solid #475569; border-radius: 8px; background: transparent; color: #e2e8f0; font-weight: 600; font-size: 0.92rem; cursor: pointer; margin-top: 8px; }
    .error { display: none; background: #450a0a; border: 1px solid #b91c1c; color: #fecaca; padding: 10px 12px; border-radius: 8px; margin-bottom: 14px; font-size: 0.88rem; }
    .scopes { list-style: none; padding: 0; margin: 0 0 16px; }
    .scopes li { padding: 8px 10px; background: #0f172a; border: 1px solid #334155; border-radius: 8px; margin-bottom: 6px; font-family: ui-monospace, monospace; font-size: 0.85rem; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; background: #1d4ed8; color: #dbeafe; font-size: 0.78rem; margin-bottom: 12px; }
    .hidden { display: none; }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">Stockroom MCP · OAuth 2.1</span>
    ${body}
  </main>
</body>
</html>`;
}

const SAFE_REDIRECT_HELPER_JS = `
  function isAllowedRedirectTarget(rawTarget, expectedCallbackRaw) {
    if (typeof rawTarget !== "string" || !rawTarget) return null;
    var dest;
    try {
      dest = new URL(rawTarget, window.location.origin);
    } catch (_) {
      return null;
    }
    if (dest.origin === window.location.origin) {
      return dest.toString();
    }
    if (expectedCallbackRaw) {
      try {
        var cb = new URL(expectedCallbackRaw);
        if (
          dest.origin === cb.origin &&
          dest.pathname === cb.pathname &&
          (dest.protocol === "https:" ||
            (dest.protocol === "http:" &&
              (dest.hostname === "localhost" || dest.hostname === "127.0.0.1")))
        ) {
          return dest.toString();
        }
      } catch (_) {}
    }
    return null;
  }
`;

function renderLoginPage(rawQuery: string, errorMessage?: string): string {
  const hasOAuthQuery = rawQuery.length > 0;
  const oauthNote = hasOAuthQuery
    ? "Sign in or create an account to continue connecting your AI client."
    : "Sign in or create a Stockroom account.";
  const errStyle = errorMessage ? ' style="display:block"' : "";

  return renderLayout(
    "Sign in",
    `
    <h1>Sign in to Stockroom</h1>
    <p class="sub">${escapeHtml(oauthNote)}</p>
    <div id="err" class="error" role="alert"${errStyle}>${escapeHtml(errorMessage ?? "")}</div>
    <div class="tabs">
      <button type="button" id="tab-signin" class="tab active">Sign in</button>
      <button type="button" id="tab-signup" class="tab">Create account</button>
    </div>
    <form id="auth-form" method="post" action="/login-submit">
      <input type="hidden" id="mode-input" name="mode" value="signin">
      <input type="hidden" name="oauth_query" value="${escapeHtml(rawQuery)}">
      <div id="name-wrap" class="hidden">
        <label for="name">Full name</label>
        <input id="name" name="name" type="text" autocomplete="name" maxlength="100">
      </div>
      <label for="email">Work email</label>
      <input id="email" name="email" type="email" required autocomplete="email" maxlength="200">
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required autocomplete="current-password" minlength="8" maxlength="200">
      <button type="submit" id="submit-btn" class="primary">Sign in</button>
    </form>
    <script>
      (function() {
        ${SAFE_REDIRECT_HELPER_JS}
        var mode = "signin";
        var tabIn = document.getElementById("tab-signin");
        var tabUp = document.getElementById("tab-signup");
        var modeInput = document.getElementById("mode-input");
        var nameWrap = document.getElementById("name-wrap");
        var nameInput = document.getElementById("name");
        var submitBtn = document.getElementById("submit-btn");
        var errBox = document.getElementById("err");
        var form = document.getElementById("auth-form");

        function setMode(next) {
          mode = next;
          modeInput.value = next;
          errBox.style.display = "none";
          if (mode === "signup") {
            tabUp.classList.add("active");
            tabIn.classList.remove("active");
            nameWrap.classList.remove("hidden");
            nameInput.required = true;
            submitBtn.textContent = "Create account";
          } else {
            tabIn.classList.add("active");
            tabUp.classList.remove("active");
            nameWrap.classList.add("hidden");
            nameInput.required = false;
            submitBtn.textContent = "Sign in";
          }
        }
        tabIn.addEventListener("click", function() { setMode("signin"); });
        tabUp.addEventListener("click", function() { setMode("signup"); });

        form.addEventListener("submit", async function(e) {
          e.preventDefault();
          errBox.style.display = "none";
          submitBtn.disabled = true;
          try {
            var email = document.getElementById("email").value.trim();
            var password = document.getElementById("password").value;
            var endpoint = mode === "signup" ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
            var payload = mode === "signup"
              ? { name: nameInput.value.trim(), email: email, password: password }
              : { email: email, password: password };

            var res = await fetch(endpoint, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              credentials: "same-origin",
              body: JSON.stringify(payload)
            });
            var data = await res.json().catch(function() { return {}; });
            if (!res.ok) {
              throw new Error(data.message || data.error || "Authentication failed.");
            }

            var rawQuery = window.location.search ? window.location.search.slice(1) : "";
            var params = new URLSearchParams(rawQuery);
            var expectedRedirectUri = params.get("redirect_uri") || "";
            if (rawQuery) {
              var contRes = await fetch("/api/auth/oauth2/continue", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "same-origin",
                body: JSON.stringify({
                  selected: true,
                  created: mode === "signup",
                  oauth_query: rawQuery
                })
              });
              var contData = await contRes.json().catch(function() { return {}; });
              var safeTarget = contRes.ok ? isAllowedRedirectTarget(contData.url, expectedRedirectUri) : null;
              if (safeTarget) {
                var targetUrl = new URL(safeTarget, window.location.origin);
                if (targetUrl.pathname === "/select-org") {
                  window.location.assign("/consent?" + rawQuery);
                } else {
                  window.location.assign(safeTarget);
                }
                return;
              }
              throw new Error(contData.error_description || contData.message || "Could not continue OAuth flow.");
            } else {
              window.location.assign("/select-org");
            }
          } catch (err) {
            errBox.textContent = err && err.message ? err.message : "Authentication failed.";
            errBox.style.display = "block";
            submitBtn.disabled = false;
          }
        });
      })();
    </script>`,
  );
}

function renderSelectOrgPage(
  orgs: Array<{ id: string; name: string; role: string }>,
  activeOrgId: string | null,
  rawQuery: string,
): string {
  const hasOAuthQuery = rawQuery.length > 0;
  if (orgs.length === 0) {
    return renderLayout(
      "No active company",
      `
      <h1>No active company</h1>
      <p class="sub">Your account has no active company memberships. Ask your Stockroom administrator to invite or restore your membership.</p>`,
    );
  }

  const optionsHtml = orgs
    .map((org) => {
      const selected = org.id === activeOrgId ? " selected" : "";
      return `<option value="${escapeHtml(org.id)}"${selected}>${escapeHtml(org.name)} (${escapeHtml(org.role)})</option>`;
    })
    .join("");

  return renderLayout(
    "Select company",
    `
    <h1>Select company</h1>
    <p class="sub">Choose which Stockroom company this connection will access. Your token is bound to this company.</p>
    <div id="err" class="error" role="alert"></div>
    <form id="org-form" method="post" action="/select-org-submit">
      <input type="hidden" name="oauth_query" value="${escapeHtml(rawQuery)}">
      <label for="orgId">Company</label>
      <select id="orgId" name="orgId" required>${optionsHtml}</select>
      <button type="submit" id="continue-btn" class="primary">${hasOAuthQuery ? "Continue authorization" : "Set active company"}</button>
    </form>
    <script>
      (function() {
        ${SAFE_REDIRECT_HELPER_JS}
        var form = document.getElementById("org-form");
        var btn = document.getElementById("continue-btn");
        var errBox = document.getElementById("err");
        form.addEventListener("submit", async function(e) {
          e.preventDefault();
          errBox.style.display = "none";
          btn.disabled = true;
          try {
            var organizationId = document.getElementById("orgId").value;
            var setRes = await fetch("/api/auth/organization/set-active", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              credentials: "same-origin",
              body: JSON.stringify({ organizationId: organizationId })
            });
            var setData = await setRes.json().catch(function() { return {}; });
            if (!setRes.ok) {
              throw new Error(setData.message || "Failed to select organization.");
            }
            var rawQuery = window.location.search ? window.location.search.slice(1) : "";
            var params = new URLSearchParams(rawQuery);
            var expectedRedirectUri = params.get("redirect_uri") || "";
            if (rawQuery) {
              var contRes = await fetch("/api/auth/oauth2/continue", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "same-origin",
                body: JSON.stringify({ postLogin: true, oauth_query: rawQuery })
              });
              var contData = await contRes.json().catch(function() { return {}; });
              var safeTarget = contRes.ok ? isAllowedRedirectTarget(contData.url, expectedRedirectUri) : null;
              if (safeTarget) {
                var targetUrl = new URL(safeTarget, window.location.origin);
                if (targetUrl.pathname === "/select-org") {
                  window.location.assign("/consent?" + rawQuery);
                } else {
                  window.location.assign(safeTarget);
                }
                return;
              }
              throw new Error(contData.error_description || contData.message || "Failed to resume OAuth flow.");
            }
            btn.textContent = "Active company updated";
            btn.disabled = false;
          } catch (err) {
            errBox.textContent = err && err.message ? err.message : "Failed to select organization.";
            errBox.style.display = "block";
            btn.disabled = false;
          }
        });
      })();
    </script>`,
  );
}

function renderConsentPage(
  clientId: string,
  scopes: string[],
  orgName: string,
  orgId: string,
  consentTx: string,
  rawQuery = "",
): string {
  const scopesHtml = scopes
    .map((s) => `<li>${escapeHtml(s)}</li>`)
    .join("");
  const switchHref = rawQuery ? `/select-org?${escapeHtml(rawQuery)}` : "/select-org";

  return renderLayout(
    "Authorize client",
    `
    <h1>Authorize MCP connection</h1>
    <p class="sub">
      Client <strong>${escapeHtml(clientId)}</strong> requests access to your data in company
      <strong>${escapeHtml(orgName)}</strong> (<code>${escapeHtml(orgId)}</code>).
      <a href="${switchHref}" style="color:#60a5fa; margin-left:6px;">Switch company</a>
    </p>
    <div id="err" class="error" role="alert"></div>
    <ul class="scopes">${scopesHtml || "<li>openid</li>"}</ul>
    <button type="button" id="allow-btn" class="primary">Allow access</button>
    <button type="button" id="deny-btn" class="secondary">Deny</button>
    <script>
      (function() {
        ${SAFE_REDIRECT_HELPER_JS}
        var expectedOrgId = ${JSON.stringify(orgId)};
        var consentTx = ${JSON.stringify(consentTx)};
        var allowBtn = document.getElementById("allow-btn");
        var denyBtn = document.getElementById("deny-btn");
        var errBox = document.getElementById("err");
        async function submitConsent(accept) {
          errBox.style.display = "none";
          allowBtn.disabled = true;
          denyBtn.disabled = true;
          try {
            var rawQuery = window.location.search ? window.location.search.slice(1) : "";
            var params = new URLSearchParams(rawQuery);
            var scope = params.get("scope") || undefined;
            var expectedRedirectUri = params.get("redirect_uri") || "";
            var res = await fetch("/consent-submit", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              credentials: "same-origin",
              body: JSON.stringify({
                accept: accept,
                scope: scope,
                oauth_query: rawQuery,
                org_id: expectedOrgId,
                consent_tx: consentTx
              })
            });
            var data = await res.json().catch(function() { return {}; });
            var nextTarget = res.ok
              ? (typeof data.url === "string" ? data.url : (typeof data.redirect_uri === "string" ? data.redirect_uri : null))
              : null;
            var safeTarget = isAllowedRedirectTarget(nextTarget, expectedRedirectUri);
            if (safeTarget) {
              window.location.assign(safeTarget);
              return;
            }
            throw new Error(data.error_description || data.message || data.error || "Consent request failed.");
          } catch (err) {
            errBox.textContent = err && err.message ? err.message : "Consent request failed.";
            errBox.style.display = "block";
            allowBtn.disabled = false;
            denyBtn.disabled = false;
          }
        }
        allowBtn.addEventListener("click", function() { submitConsent(true); });
        denyBtn.addEventListener("click", function() { submitConsent(false); });
      })();
    </script>`,
  );
}

export async function handleAuthUiRequest(
  request: Request,
  env: Pick<Env, "AUTH_DB" | "BETTER_AUTH_SECRET">,
  authOrFactory: AppAuth | (() => AppAuth) | null,
): Promise<Response | null> {
  const url = new URL(request.url);
  const rawQuery = url.search.length > 1 ? url.search.slice(1) : "";
  const resolveAuth = (): AppAuth | null =>
    typeof authOrFactory === "function" ? authOrFactory() : authOrFactory;

  if (request.method === "GET" && url.pathname === "/login") {
    return htmlResponse(renderLoginPage(rawQuery));
  }

  if (!authOrFactory) {
    return null;
  }

  // Fail-safe POST fallback when JavaScript is unavailable: requires valid same-origin Origin header.
  if (request.method === "POST" && url.pathname === "/login-submit") {
    const validatedOrigin = validateSameOriginPost(request, url);
    if (!validatedOrigin) {
      return Response.json(
        { error: "CSRF validation failed: missing or invalid Origin." },
        { status: 403 },
      );
    }

    const auth = resolveAuth();
    if (!auth) return null;

    const rawBody = await request.text();
    const form = new URLSearchParams(rawBody);
    const mode = form.get("mode") ?? "signin";
    const email = (form.get("email") ?? "").trim();
    const password = form.get("password") ?? "";
    const name = (form.get("name") ?? "").trim();
    const oauthQuery = form.get("oauth_query") ?? "";

    const endpoint =
      mode === "signup"
        ? `${url.origin}/api/auth/sign-up/email`
        : `${url.origin}/api/auth/sign-in/email`;

    const authRes = await auth.handler(
      new Request(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: validatedOrigin,
          ...(request.headers.get("cf-connecting-ip")
            ? { "cf-connecting-ip": request.headers.get("cf-connecting-ip")! }
            : {}),
        },
        body: JSON.stringify(
          mode === "signup" ? { name, email, password } : { email, password },
        ),
      }),
    );

    if (!authRes.ok) {
      await authRes.text().catch(() => {});
      return htmlResponse(renderLoginPage(oauthQuery, "Authentication failed."), 401);
    }

    const headers = new Headers();
    const getSetCookie = (authRes.headers as unknown as { getSetCookie?: () => string[] })
      .getSetCookie;
    const cookies =
      typeof getSetCookie === "function"
        ? getSetCookie.call(authRes.headers)
        : authRes.headers.get("set-cookie")
          ? [authRes.headers.get("set-cookie")!]
          : [];
    await authRes.text().catch(() => {});
    for (const c of cookies) {
      headers.append("Set-Cookie", c);
    }
    const target = oauthQuery ? `/select-org?${oauthQuery}` : "/select-org";
    headers.set("Location", new URL(target, url.origin).toString());
    return new Response(null, { status: 303, headers });
  }

  if (request.method === "POST" && url.pathname === "/select-org-submit") {
    const validatedOrigin = validateSameOriginPost(request, url);
    if (!validatedOrigin) {
      return Response.json(
        { error: "CSRF validation failed: missing or invalid Origin." },
        { status: 403 },
      );
    }

    const auth = resolveAuth();
    if (!auth) return null;

    const rawBody = await request.text();
    const form = new URLSearchParams(rawBody);
    const orgId = (form.get("orgId") ?? "").trim();
    const oauthQuery = form.get("oauth_query") ?? "";
    const setActiveRes = await auth.handler(
      new Request(`${url.origin}/api/auth/organization/set-active`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: validatedOrigin,
          Cookie: request.headers.get("cookie") ?? "",
          ...(request.headers.get("cf-connecting-ip")
            ? { "cf-connecting-ip": request.headers.get("cf-connecting-ip")! }
            : {}),
        },
        body: JSON.stringify({ organizationId: orgId }),
      }),
    );
    const setActiveOk = setActiveRes.ok;
    await setActiveRes.text().catch(() => {});
    if (!setActiveOk) {
      return Response.redirect(
        new URL(oauthQuery ? `/select-org?${oauthQuery}` : "/select-org", url.origin).toString(),
        303,
      );
    }
    const target = oauthQuery ? `/consent?${oauthQuery}` : "/select-org";
    return Response.redirect(new URL(target, url.origin).toString(), 303);
  }

  if (request.method === "POST" && url.pathname === "/consent-submit") {
    const validatedOrigin = validateSameOriginPost(request, url);
    if (!validatedOrigin) {
      return Response.json(
        { error: "CSRF validation failed: missing or invalid Origin." },
        { status: 403 },
      );
    }

    const auth = resolveAuth();
    if (!auth) return null;

    const sessionRes = await auth.api.getSession({ headers: request.headers });
    if (!sessionRes?.user) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    let body: {
      accept?: boolean;
      scope?: string;
      oauth_query?: string;
      org_id?: string;
      consent_tx?: string;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const orgId = typeof body.org_id === "string" ? body.org_id : "";
    const oauthQuery = typeof body.oauth_query === "string" ? body.oauth_query : "";
    const consentTx = typeof body.consent_tx === "string" ? body.consent_tx : "";

    const validTx = await verifyConsentTx(
      env.BETTER_AUTH_SECRET,
      sessionRes.user.id,
      orgId,
      oauthQuery,
      consentTx,
    );
    if (!validTx) {
      return Response.json(
        { error: "Invalid or tampered consent transaction binding." },
        { status: 403 },
      );
    }

    const membership = await verifyUserOrgMembership(
      env.AUTH_DB,
      sessionRes.user.id,
      orgId,
    );
    if (!membership) {
      return Response.json(
        { error: "User is not an active member of the consent organization." },
        { status: 403 },
      );
    }

    // Bind the exact displayed orgId for this single consent transaction inside AsyncLocalStorage.
    // We await auth.handler and convert its body to a plain JSON response to prevent streaming
    // body issues in environments where auth.handler might return a live-streamed response.
    const consentHandlerResponse = await consentTxStorage.run(
      { userId: sessionRes.user.id, orgId },
      () =>
        auth.handler(
          new Request(`${url.origin}/api/auth/oauth2/consent`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Accept": "application/json",
              Origin: validatedOrigin,
              Cookie: request.headers.get("cookie") ?? "",
              ...(request.headers.get("cf-connecting-ip")
                ? { "cf-connecting-ip": request.headers.get("cf-connecting-ip")! }
                : {}),
            },
            body: JSON.stringify({
              accept: Boolean(body.accept),
              scope: body.scope,
              oauth_query: oauthQuery,
            }),
          }),
        ),
    );

    // Eagerly buffer the response body so the caller can safely call .json() on it.
    let consentBody: unknown;
    try {
      consentBody = await consentHandlerResponse.json();
    } catch {
      const rawText = await consentHandlerResponse.text().catch(() => "");
      return new Response(
        JSON.stringify({ error: "consent_failed", error_description: rawText || "Consent handler returned non-JSON." }),
        { status: consentHandlerResponse.ok ? 500 : consentHandlerResponse.status, headers: { "Content-Type": "application/json" } },
      );
    }

    return new Response(JSON.stringify(consentBody), {
      status: consentHandlerResponse.status,
      headers: {
        "Content-Type": "application/json",
        ...(consentHandlerResponse.headers.has("set-cookie")
          ? { "Set-Cookie": consentHandlerResponse.headers.get("set-cookie")! }
          : {}),
      },
    });
  }

  if (request.method === "POST" && url.pathname === "/accept-invitation") {
    const validatedOrigin = validateSameOriginPost(request, url);
    if (!validatedOrigin) {
      return Response.json(
        { error: "CSRF validation failed: missing or invalid Origin." },
        { status: 403 },
      );
    }
    const auth = resolveAuth();
    if (!auth) return null;

    const sessionRes = await auth.api.getSession({ headers: request.headers });
    if (!sessionRes?.user) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    const rawBody = await request.text();
    const form = new URLSearchParams(rawBody);
    const invitationId = (form.get("id") ?? "").trim();
    if (!invitationId) {
      return htmlResponse(
        renderLayout("Invalid invitation", `<h1>Invalid invitation</h1><p class="sub">Missing invitation ID.</p>`),
        400,
      );
    }

    const inv = await env.AUTH_DB.prepare(
      `SELECT id, organizationId, email, role, status, expiresAt
       FROM invitation
       WHERE id = ?
       LIMIT 1`,
    )
      .bind(invitationId)
      .first<{
        id: string;
        organizationId: string;
        email: string;
        role: string;
        status: string;
        expiresAt: number | string;
      }>();

    if (!inv) {
      return htmlResponse(
        renderLayout("Invitation not found", `<h1>Invitation not found</h1><p class="sub">This invitation does not exist.</p>`),
        404,
      );
    }

    if (inv.status !== "pending") {
      return htmlResponse(
        renderLayout("Invitation unavailable", `<h1>Invitation unavailable</h1><p class="sub">This invitation is ${escapeHtml(inv.status)}.</p>`),
        400,
      );
    }

    const expiresMs = typeof inv.expiresAt === "number" ? inv.expiresAt : Date.parse(String(inv.expiresAt));
    if (Number.isFinite(expiresMs) && expiresMs <= Date.now()) {
      return htmlResponse(
        renderLayout("Invitation expired", `<h1>Invitation expired</h1><p class="sub">Ask an administrator for a new invitation.</p>`),
        400,
      );
    }

    if (sessionRes.user.email.toLowerCase() !== inv.email.toLowerCase()) {
      return htmlResponse(
        renderLayout(
          "Email mismatch",
          `<h1>Email mismatch</h1><p class="sub">You are signed in as ${escapeHtml(sessionRes.user.email)}, which does not match this invitation.</p>`,
        ),
        403,
      );
    }

    const memberId = crypto.randomUUID();
    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare(
        `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
      ).bind(memberId, inv.organizationId, sessionRes.user.id, inv.role || "member", Date.now()),
      env.AUTH_DB.prepare(
        `UPDATE invitation SET status = 'accepted' WHERE id = ?`,
      ).bind(inv.id),
    ]);

    return htmlResponse(
      renderLayout(
        "Invitation accepted",
        `<h1>Invitation accepted</h1><p class="sub">You are now a member (${escapeHtml(inv.role || "member")}). You can now <a href="/select-org" style="color:#60a5fa;">select this company</a> when connecting your MCP client.</p>`,
      ),
    );
  }

  if (request.method !== "GET") {
    return null;
  }

  if (url.pathname === "/login") {
    return htmlResponse(renderLoginPage(rawQuery));
  }

  if (url.pathname === "/select-org") {
    const auth = resolveAuth();
    if (!auth) return null;
    const sessionRes = await auth.api.getSession({ headers: request.headers });
    if (!sessionRes?.user) {
      const loginUrl = new URL("/login", url.origin);
      loginUrl.search = url.search;
      return Response.redirect(loginUrl.toString(), 302);
    }

    const rows = await env.AUTH_DB.prepare(
      `SELECT o.id, o.name, m.role
       FROM member m
       JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ?
       ORDER BY m.createdAt ASC`,
    )
      .bind(sessionRes.user.id)
      .all<{ id: string; name: string; role: string }>();

    const activeOrgId =
      ((sessionRes.session as Record<string, unknown>).activeOrganizationId as
        | string
        | null
        | undefined) ?? null;

    return htmlResponse(renderSelectOrgPage(rows.results, activeOrgId, rawQuery));
  }

  if (url.pathname === "/consent") {
    const auth = resolveAuth();
    if (!auth) return null;
    const sessionRes = await auth.api.getSession({ headers: request.headers });
    if (!sessionRes?.user) {
      const loginUrl = new URL("/login", url.origin);
      loginUrl.search = url.search;
      return Response.redirect(loginUrl.toString(), 302);
    }

    const clientId = url.searchParams.get("client_id") ?? "MCP Client";
    const scopes = (url.searchParams.get("scope") ?? "openid")
      .split(/\s+/)
      .filter(Boolean);

    const activeOrgId =
      ((sessionRes.session as Record<string, unknown>).activeOrganizationId as
        | string
        | null
        | undefined) ?? null;

    if (!activeOrgId) {
      const selectOrgUrl = new URL("/select-org", url.origin);
      selectOrgUrl.search = url.search;
      return Response.redirect(selectOrgUrl.toString(), 302);
    }

    const org = await env.AUTH_DB.prepare(
      `SELECT o.id, o.name
       FROM member m
       JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ? AND m.organizationId = ?
       LIMIT 1`,
    )
      .bind(sessionRes.user.id, activeOrgId)
      .first<{ id: string; name: string }>();

    if (!org) {
      const selectOrgUrl = new URL("/select-org", url.origin);
      selectOrgUrl.search = url.search;
      return Response.redirect(selectOrgUrl.toString(), 302);
    }

    const consentTx = await signConsentTx(
      env.BETTER_AUTH_SECRET,
      sessionRes.user.id,
      org.id,
      rawQuery,
    );
    return htmlResponse(renderConsentPage(clientId, scopes, org.name, org.id, consentTx, rawQuery));
  }

  if (url.pathname === "/accept-invitation") {
    const auth = resolveAuth();
    if (!auth) return null;
    const invitationId = (url.searchParams.get("id") ?? "").trim();
    if (!invitationId) {
      return htmlResponse(
        renderLayout("Invalid invitation", `<h1>Invalid invitation</h1><p class="sub">Missing invitation ID.</p>`),
        400,
      );
    }

    const sessionRes = await auth.api.getSession({ headers: request.headers });
    if (!sessionRes?.user) {
      return htmlResponse(
        renderLayout(
          "Sign in required",
          `<h1>Sign in required</h1><p class="sub">Please <a href="/login" style="color:#60a5fa;">sign in</a> with your invited email address, then return to this invitation link.</p>`,
        ),
        401,
      );
    }

    const inv = await env.AUTH_DB.prepare(
      `SELECT i.id, i.organizationId, o.name AS orgName, i.email, i.role, i.status, i.expiresAt
       FROM invitation i
       JOIN organization o ON o.id = i.organizationId
       WHERE i.id = ?
       LIMIT 1`,
    )
      .bind(invitationId)
      .first<{
        id: string;
        organizationId: string;
        orgName: string;
        email: string;
        role: string;
        status: string;
        expiresAt: number | string;
      }>();

    if (!inv) {
      return htmlResponse(
        renderLayout("Invitation not found", `<h1>Invitation not found</h1><p class="sub">This invitation does not exist.</p>`),
        404,
      );
    }

    return htmlResponse(
      renderLayout(
        "Accept invitation",
        `
        <h1>Join ${escapeHtml(inv.orgName)}</h1>
        <p class="sub">You are signed in as <strong>${escapeHtml(sessionRes.user.email)}</strong>. Invitation role: <strong>${escapeHtml(inv.role)}</strong> (status: ${escapeHtml(inv.status)}).</p>
        <form method="post" action="/accept-invitation">
          <input type="hidden" name="id" value="${escapeHtml(inv.id)}">
          <button type="submit" class="primary">Accept invitation</button>
        </form>`,
      ),
    );
  }

  return null;
}
