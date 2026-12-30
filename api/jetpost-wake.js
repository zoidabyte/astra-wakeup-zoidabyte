import { verifySignature } from "../lib/verify-signature.js";
import { processEvent } from "../lib/process-event.js";

const MAX_BODY_BYTES = 64 * 1024; // 64 KB

export const config = {
  api: {
    bodyParser: false
  }
};

async function readRawBody(req) {
  const chunks = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;

    if (total > MAX_BODY_BYTES) {
      const err = new Error("Payload too large");
      err.code = "PAYLOAD_TOO_LARGE";
      throw err;
    }

    chunks.push(buf);
  }

  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  let rawBody;
  try {
    rawBody = await readRawBody(req);
  } catch (err) {
    if (err?.code === "PAYLOAD_TOO_LARGE") {
      return res.status(413).json({ ok: false, error: "Payload too large" });
    }
    return res.status(400).json({ ok: false, error: "Failed to read request body" });
  }

  try {
    const auth = verifySignature(req, rawBody);

    if (!auth.ok) {
      const status = auth.reason === "misconfigured_secret" ? 500 : 401;
      return res.status(status).json({
        ok: false,
        error: "Webhook authentication failed",
        reason: auth.reason
      });
    }

    let payload;
    try {
      payload = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return res.status(400).json({ ok: false, error: "Invalid JSON" });
    }

    const result = await processEvent(payload, { webhookId: auth.webhookId });

    return res.status(200).json({
      ok: true,
      received: true,
      webhookId: auth.webhookId,
      result
    });
  } catch (error) {
    console.error("Astra webhook error:", error.message);
    return res.status(500).json({ ok: false, error: "Internal processing error" });
  }
}
