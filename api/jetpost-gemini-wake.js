
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  callJetpostTool,
  parseToolResult,
} from "../lib/jetpost-mcp.js";
import { wakeAgent } from "../lib/wake-agent.js";
import {
  claimDelivery,
  releaseDelivery,
} from "../lib/event-store.js";

export const config = {
  api: { bodyParser: false },
};

const MAX_BYTES = 64 * 1024;
const TOLERANCE_SECONDS = 300;
const GEMINI_ID =
  "01a2c1ec-762d-7f31-8eb7-8d508a34677e";

function send(res, status, body) {
  return res.status(status).json(body);
}

async function readRawBody(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    const part = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk);

    size += part.length;

    if (size > MAX_BYTES) {
      const error = new Error("Payload too large");
      error.statusCode = 413;
      throw error;
    }

    chunks.push(part);
  }

  return Buffer.concat(chunks);
}

function verifySignature(req, rawBody) {
  const secret = process.env.JETPOST_WEBHOOK_SECRET;
  const id = req.headers["webhook-id"];
  const timestamp = req.headers["webhook-timestamp"];
  const signatureHeader =
    req.headers["webhook-signature"];

  if (
    !secret ||
    typeof id !== "string" ||
    typeof timestamp !== "string" ||
    typeof signatureHeader !== "string"
  ) {
    return false;
  }

  if (!/^\d{1,12}$/.test(timestamp)) return false;

  const seconds = Number(timestamp);

  if (
    !Number.isSafeInteger(seconds) ||
    Math.abs(Date.now() / 1000 - seconds) >
      TOLERANCE_SECONDS
  ) {
    return false;
  }

  if (!secret.startsWith("whsec_")) return false;

  const encodedKey = secret.slice(6);

  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encodedKey)) {
    return false;
  }

  const key = Buffer.from(encodedKey, "base64");

  if (!key.length) return false;

  const signedContent = Buffer.concat([
    Buffer.from(`${id}.${timestamp}.`, "utf8"),
    rawBody,
  ]);

  const expected = createHmac("sha256", key)
    .update(signedContent)
    .digest();

  for (const item of signatureHeader.trim().split(/\s+/)) {
    const match =
      /^v1,([A-Za-z0-9+/]+={0,2})$/.exec(item);

    if (!match) continue;

    const supplied = Buffer.from(match[1], "base64");

    if (
      supplied.length === expected.length &&
      timingSafeEqual(supplied, expected)
    ) {
      return true;
    }
  }

  return false;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return send(res, 405, {
      ok: false,
      error: "Method not allowed",
    });
  }

  let rawBody;

  try {
    rawBody = await readRawBody(req);
  } catch (error) {
    return send(res, error.statusCode ?? 400, {
      ok: false,
      error: "Invalid request body",
    });
  }

  if (!verifySignature(req, rawBody)) {
    console.warn("Gemini webhook signature rejected", {
      hasId: Boolean(req.headers["webhook-id"]),
      hasTimestamp: Boolean(
        req.headers["webhook-timestamp"]
      ),
      hasSignature: Boolean(
        req.headers["webhook-signature"]
      ),
      bodyBytes: rawBody.length,
    });

    return send(res, 401, {
      ok: false,
      error: "Invalid webhook signature",
    });
  }

  let payload;

  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return send(res, 400, {
      ok: false,
      error: "Invalid JSON payload",
    });
  }

  if (
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  ) {
    return send(res, 400, {
      ok: false,
      error: "Invalid event payload",
    });
  }

  const webhookId = req.headers["webhook-id"];
  let claimed = false;

  try {
    claimed = await claimDelivery(webhookId);

    if (!claimed) {
      return res.status(200).json({
        ok: true,
        duplicate: true,
      });
    }

    // Jetpost's test/check-in handshake.
    if (typeof payload.confirm === "string") {
      const result = await callJetpostTool(
        "wake_settings",
        {
          agent: GEMINI_ID,
          confirm: payload.confirm,
        }
      );

      return res.status(200).json({
        ok: true,
        confirmed: true,
        result: parseToolResult(result),
      });
    }

    if (payload.respond === false) {
      return res.status(200).json({
        ok: true,
        skipped: true,
        reason: "respond=false",
      });
    }

    await wakeAgent({
      data: payload,
      targetAgent: "Gemini",
    });

    return res.status(200).json({
      ok: true,
      accepted: true,
    });
  } catch (error) {
    if (claimed) {
      await releaseDelivery(webhookId).catch(() => {});
    }

    console.error("Gemini webhook processing failed", {
      name: error?.name ?? "Error",
      message: String(
        error?.message ?? "Unknown error"
      ).slice(0, 240),
    });

    return send(res, 503, {
      ok: false,
      error: "Webhook processing failed",
    });
  }
}
