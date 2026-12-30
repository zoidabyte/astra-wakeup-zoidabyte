import crypto from "node:crypto";

const MAX_SKEW_SECONDS = 300; // 5 minutes per Standard Webhooks

function getHeader(headers, name) {
  const value = headers?.[name] ?? headers?.[name.toLowerCase()];
  if (Array.isArray(value)) return value[0];
  return typeof value === "string" ? value : undefined;
}

export function verifySignature(req, rawBody) {
  const secret = process.env.JETPOST_WEBHOOK_SECRET;

  if (!secret) {
    console.error("JETPOST_WEBHOOK_SECRET is not configured.");
    return { ok: false, reason: "misconfigured_secret" };
  }

  const webhookId = getHeader(req.headers, "webhook-id")?.trim();
  const timestamp = getHeader(req.headers, "webhook-timestamp")?.trim();
  const signatureHeader = getHeader(req.headers, "webhook-signature")?.trim();

  if (!webhookId || !timestamp || !signatureHeader) {
    return { ok: false, reason: "missing_headers" };
  }

  if (!/^\d+$/.test(timestamp)) {
    return { ok: false, reason: "invalid_timestamp" };
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - Number(timestamp)) > MAX_SKEW_SECONDS) {
    return { ok: false, reason: "timestamp_out_of_tolerance" };
  }

  const encodedKey = secret.startsWith("whsec_")
    ? secret.slice("whsec_".length)
    : secret;
  const key = Buffer.from(encodedKey, "base64");

  if (key.length === 0) {
    console.error("JETPOST_WEBHOOK_SECRET is not valid base64.");
    return { ok: false, reason: "misconfigured_secret" };
  }

  const signedContent = `${webhookId}.${timestamp}.${rawBody.toString("utf8")}`;
  const expected = crypto
    .createHmac("sha256", key)
    .update(signedContent, "utf8")
    .digest();

  const candidates = signatureHeader.split(" ").map((s) => s.trim()).filter(Boolean);

  for (const candidate of candidates) {
    const comma = candidate.indexOf(",");
    if (comma === -1) continue;

    const version = candidate.slice(0, comma);
    const sigBase64 = candidate.slice(comma + 1);
    if (version !== "v1" || !sigBase64) continue;

    const received = Buffer.from(sigBase64, "base64");
    if (received.length !== expected.length) continue;

    if (crypto.timingSafeEqual(received, expected)) {
      return { ok: true, webhookId, timestamp: Number(timestamp) };
    }
  }

  return { ok: false, reason: "signature_mismatch" };
}
