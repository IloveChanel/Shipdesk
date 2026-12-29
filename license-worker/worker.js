var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/stripe.js
var KEY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function generateLicenseKey(prefix = "SD") {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  const groups = [];
  for (let g = 0; g < 4; g++) {
    let chunk = "";
    for (let i = 0; i < 4; i++) {
      chunk += KEY_ALPHABET[bytes[g * 4 + i] % KEY_ALPHABET.length];
    }
    groups.push(chunk);
  }
  return `${prefix}-${groups.join("-")}`;
}
__name(generateLicenseKey, "generateLicenseKey");
function hexToBytes(hex) {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}
__name(hexToBytes, "hexToBytes");
async function verifyStripeSignature(rawBody, sigHeader, secret, { toleranceSec = 300, nowSec = Math.floor(Date.now() / 1e3) } = {}) {
  if (!rawBody || !sigHeader || !secret) return false;
  let timestamp = null;
  const v1Sigs = [];
  for (const part of String(sigHeader).split(",")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k === "t") timestamp = Number(v);
    else if (k === "v1" && v) v1Sigs.push(v);
  }
  if (!Number.isFinite(timestamp) || !v1Sigs.length) return false;
  if (toleranceSec > 0 && Math.abs(nowSec - timestamp) > toleranceSec) return false;
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const payload = enc.encode(`${timestamp}.${rawBody}`);
  for (const sigHex of v1Sigs) {
    const sigBytes = hexToBytes(sigHex);
    if (!sigBytes) continue;
    if (await globalThis.crypto.subtle.verify("HMAC", key, sigBytes, payload)) {
      return true;
    }
  }
  return false;
}
__name(verifyStripeSignature, "verifyStripeSignature");
async function stripeApi(path, secretKey, { method = "POST", form = null, fetchImpl = globalThis.fetch } = {}) {
  const headers = { Authorization: `Bearer ${secretKey}` };
  const init = { method, headers };
  if (form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  }
  const res = await fetchImpl(`https://api.stripe.com/v1${path}`, init);
  const json = await res.json();
  if (!res.ok) {
    throw new Error(json.error?.message || `Stripe API error ${res.status}`);
  }
  return json;
}
__name(stripeApi, "stripeApi");

// src/worker.js
var CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};
function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS }
  });
}
__name(jsonResponse, "jsonResponse");
function htmlResponse(html, status = 200) {
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" }
  });
}
__name(htmlResponse, "htmlResponse");
function getAllowedApps(env) {
  return new Set(
    String(env.ALLOWED_APPS || "shipdesk,domainguard,bundle").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)
  );
}
__name(getAllowedApps, "getAllowedApps");
function getPriceMap(env) {
  if (!env.PRICE_MAP_JSON) return {};
  try {
    return JSON.parse(env.PRICE_MAP_JSON);
  } catch {
    return {};
  }
}
__name(getPriceMap, "getPriceMap");
function prefixForApp(appSlug) {
  if (appSlug === "domainguard") return "DG";
  if (appSlug === "bundle") return "SB";
  return "SD";
}
__name(prefixForApp, "prefixForApp");
async function upsertLicenseFromSession(db, session, fallbackApp = "shipdesk") {
  const now = Math.floor(Date.now() / 1e3);
  const appSlug = String(session.metadata?.app_slug || fallbackApp).toLowerCase();
  const email = session.customer_details?.email || session.customer_email || null;
  const customerId = typeof session.customer === "string" ? session.customer : session.customer?.id || null;
  const subscriptionId = typeof session.subscription === "string" ? session.subscription : session.subscription?.id || null;
  const periodEnd = typeof session.subscription === "object" && session.subscription?.current_period_end ? Number(session.subscription.current_period_end) : null;
  const existing = await db.prepare("SELECT license_key FROM licenses WHERE stripe_session_id = ?").bind(session.id).first();
  if (existing?.license_key) {
    await db.prepare("UPDATE licenses SET status = 'active', email = COALESCE(?, email), current_period_end = COALESCE(?, current_period_end), updated_at = ? WHERE stripe_session_id = ?").bind(email, periodEnd, now, session.id).run();
    return { licenseKey: existing.license_key, appSlug };
  }
  const licenseKey = generateLicenseKey(prefixForApp(appSlug));
  await db.prepare(`INSERT INTO licenses (
      license_key, email, app_slug, status, plan, stripe_customer_id,
      stripe_subscription_id, stripe_session_id, current_period_end, created_at, updated_at
    ) VALUES (?, ?, ?, 'active', 'pro', ?, ?, ?, ?, ?, ?)`).bind(licenseKey, email, appSlug, customerId, subscriptionId, session.id, periodEnd, now, now).run();
  return { licenseKey, appSlug };
}
__name(upsertLicenseFromSession, "upsertLicenseFromSession");
async function handleRequest(request, env, fetchImpl = globalThis.fetch) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/health") {
    return jsonResponse({ ok: true, service: "shipdesk-license-api" });
  }
  if (request.method === "POST" && url.pathname === "/v1/checkout") {
    const body = await request.json().catch(() => ({}));
    const app = String(body.app || "shipdesk").trim().toLowerCase();
    const planKey = String(body.plan || app).trim().toLowerCase();
    if (!getAllowedApps(env).has(app)) {
      return jsonResponse({ error: "Unsupported app slug" }, 400);
    }
    const priceMap = getPriceMap(env);
    const entry = priceMap[planKey] || priceMap[app];
    const priceId = typeof entry === "string" ? entry : entry?.priceId;
    const mode = typeof entry === "object" && entry?.mode ? entry.mode : "payment";
    if (!priceId || !env.STRIPE_SECRET_KEY) {
      return jsonResponse({ error: "Stripe checkout is not configured yet on this Worker." }, 503);
    }
    const form = {
      mode,
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": "1",
      success_url: `${url.origin}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${url.origin}/cancel`,
      "metadata[app_slug]": planKey === "bundle" ? "bundle" : app,
      allow_promotion_codes: "true"
    };
    if (body.email) form.customer_email = String(body.email).trim();
    if (mode === "subscription") {
      form["subscription_data[metadata][app_slug]"] = planKey === "bundle" ? "bundle" : app;
    }
    const session = await stripeApi("/checkout/sessions", env.STRIPE_SECRET_KEY, { form, fetchImpl });
    return jsonResponse({ url: session.url, sessionId: session.id });
  }
  if (request.method === "GET" && url.pathname === "/success") {
    const sessionId = url.searchParams.get("session_id");
    if (!sessionId) {
      return htmlResponse("<h1>Missing session_id</h1>", 400);
    }
    let row = await env.DB.prepare("SELECT license_key, app_slug, status FROM licenses WHERE stripe_session_id = ?").bind(sessionId).first();
    if (!row && env.STRIPE_SECRET_KEY) {
      const session = await stripeApi(
        `/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=subscription`,
        env.STRIPE_SECRET_KEY,
        { method: "GET", fetchImpl }
      );
      if (session.payment_status === "paid" || session.status === "complete") {
        const created = await upsertLicenseFromSession(env.DB, session);
        row = { license_key: created.licenseKey, app_slug: created.appSlug, status: "active" };
      }
    }
    if (!row) {
      return htmlResponse("<h2>Payment is still processing. Refresh this page in a moment.</h2>", 202);
    }
    const safeKey = String(row.license_key).replace(/[^A-Z0-9-]/g, "");
    return htmlResponse(`<!doctype html>
<html><head><meta charset="utf-8"><title>Your ShipDesk License Key</title>
<style>
  body { background:#10131c; color:#eef2ff; font-family:system-ui,sans-serif; display:grid; place-items:center; min-height:100vh; margin:0; }
  .card { background:#171c29; border:1px solid #273047; border-radius:12px; padding:28px; max-width:460px; text-align:center; }
  code { display:block; background:#0b0e15; border:1px solid #273047; padding:14px; border-radius:8px; font-size:20px; letter-spacing:1px; margin:16px 0; user-select:all; }
  button { background:#5b8cff; color:#fff; border:0; border-radius:8px; padding:10px 18px; font-weight:600; cursor:pointer; }
</style></head>
<body><div class="card">
  <h1>Thank you!</h1>
  <p>Paste this license key into your extension to unlock Pro:</p>
  <code id="k">${safeKey}</code>
  <button onclick="navigator.clipboard.writeText(document.getElementById('k').textContent);this.textContent='Copied!'">Copy License Key</button>
</div></body></html>`);
  }
  if (request.method === "GET" && url.pathname === "/cancel") {
    return htmlResponse("<!doctype html><html><body style='background:#10131c;color:#eef2ff;font-family:system-ui;padding:40px;text-align:center'><h2>Checkout canceled</h2><p>You can close this tab and return to the extension.</p></body></html>");
  }
  if (request.method === "POST" && url.pathname === "/webhooks/stripe") {
    const rawBody = await request.text();
    const sig = request.headers.get("Stripe-Signature");
    const ok = await verifyStripeSignature(rawBody, sig, env.STRIPE_WEBHOOK_SECRET);
    if (!ok) {
      return jsonResponse({ error: "Invalid Stripe signature" }, 400);
    }
    const event = JSON.parse(rawBody);
    const obj = event.data?.object || {};
    const now = Math.floor(Date.now() / 1e3);
    if (event.type === "checkout.session.completed") {
      if (obj.payment_status === "paid" || obj.status === "complete") {
        await upsertLicenseFromSession(env.DB, obj);
      }
    } else if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
      const status = event.type === "customer.subscription.deleted" ? "canceled" : String(obj.status || "active");
      const periodEnd = obj.current_period_end ? Number(obj.current_period_end) : null;
      await env.DB.prepare("UPDATE licenses SET status = ?, current_period_end = COALESCE(?, current_period_end), updated_at = ? WHERE stripe_subscription_id = ?").bind(status, periodEnd, now, obj.id).run();
    } else if (event.type === "charge.refunded" && obj.refunded === true && obj.customer) {
      await env.DB.prepare("UPDATE licenses SET status = 'revoked', updated_at = ? WHERE stripe_customer_id = ?").bind(now, obj.customer).run();
    }
    return jsonResponse({ received: true });
  }
  if (request.method === "POST" && url.pathname === "/v1/verify") {
    const body = await request.json().catch(() => ({}));
    const licenseKey = String(body.licenseKey || "").trim().toUpperCase();
    const app = String(body.app || "shipdesk").trim().toLowerCase();
    if (!licenseKey) {
      return jsonResponse({ valid: false, reason: "Missing licenseKey" }, 400);
    }
    const row = await env.DB.prepare("SELECT license_key, app_slug, status, plan, current_period_end FROM licenses WHERE license_key = ?").bind(licenseKey).first();
    if (!row) {
      return jsonResponse({ valid: false, status: "not_found", app });
    }
    const appMatch = row.app_slug === app || row.app_slug === "bundle";
    const statusOk = row.status === "active" || row.status === "trialing";
    const now = Math.floor(Date.now() / 1e3);
    const notExpired = !row.current_period_end || Number(row.current_period_end) + 86400 > now;
    return jsonResponse({
      valid: appMatch && statusOk && notExpired,
      status: row.status,
      app: row.app_slug,
      plan: row.plan,
      expiresAt: row.current_period_end || null,
      checkedAt: now
    });
  }
  if (request.method === "POST" && url.pathname === "/v1/portal") {
    const body = await request.json().catch(() => ({}));
    const licenseKey = String(body.licenseKey || "").trim().toUpperCase();
    if (!licenseKey || !env.STRIPE_SECRET_KEY) {
      return jsonResponse({ error: "Missing license key or Stripe config" }, 400);
    }
    const row = await env.DB.prepare("SELECT stripe_customer_id FROM licenses WHERE license_key = ?").bind(licenseKey).first();
    if (!row?.stripe_customer_id) {
      return jsonResponse({ error: "No Stripe customer linked to that license key" }, 404);
    }
    const portal = await stripeApi("/billing_portal/sessions", env.STRIPE_SECRET_KEY, {
      form: {
        customer: row.stripe_customer_id,
        return_url: `${url.origin}/cancel`
      },
      fetchImpl
    });
    return jsonResponse({ url: portal.url });
  }
  return jsonResponse({ error: "Not found" }, 404);
}
__name(handleRequest, "handleRequest");
var worker_default = {
  fetch(request, env) {
    return handleRequest(request, env);
  }
};
export {
  worker_default as default,
  handleRequest
};
