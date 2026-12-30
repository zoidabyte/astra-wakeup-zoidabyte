
import {
  experimental_verifyMcpEvent,
} from "@vercel/connect/mcp";

import { processEvent } from "../lib/process-event.js";

export const config = {
  api: {
    bodyParser: false,
  },
};

function send(res, status, body) {
  return res.status(status).json(body);
}

async function readBody(req) {
  const chunks = [];
  let total = 0;

  const MAX_BYTES = 64 * 1024;

  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk);

    total += buffer.length;

    if (total > MAX_BYTES) {
      const error = new Error("Payload too large");
      error.statusCode = 413;
      throw error;
    }

    chunks.push(buffer);
  }

  return Buffer.concat(chunks);
}

function createHeaders(incoming) {
  const headers = new Headers();

  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined) continue;

    headers.set(
      name,
      Array.isArray(value)
        ? value.join(", ")
        : String(value)
    );
  }

  return headers;
}

function getSafeDiagnostics(req, body) {
  let payloadKeys = [];

  try {
    const parsed = JSON.parse(body.toString("utf8"));

    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed)
    ) {
      payloadKeys = Object.keys(parsed).slice(0, 40);
    } else {
      payloadKeys = ["<json-non-object>"];
    }
  } catch {
    payloadKeys = ["<non-json-or-empty>"];
  }

  const authorization = req.headers.authorization;

  const authorizationScheme =
    typeof authorization === "string"
      ? authorization.trim().split(/\s+/, 1)[0] || "<empty>"
      : "<absent>";

  return {
    path: "/api/jetpost-wake",
    method: req.method,
    headerNames: Object.keys(req.headers)
      .map((name) => name.toLowerCase())
      .sort(),
    authorizationScheme,
    contentType: req.headers["content-type"] ?? null,
    payloadBytes: body.length,
    payloadKeys,
  };
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");

    return send(res, 405, {
      ok: false,
      error: "Method not allowed",
    });
  }

  let body;

  try {
    body = await readBody(req);
  } catch (error) {
    return send(res, error.statusCode ?? 400, {
      ok: false,
      error: error.message,
    });
  }

  let delivery;

  try {
    const host = req.headers.host ?? "localhost";

    const request = new Request(
      new URL(req.url, `https://${host}`),
      {
        method: "POST",
        headers: createHeaders(req.headers),
        body,
      }
    );

    delivery = await experimental_verifyMcpEvent(
      request,
      {
        path: "/api/jetpost-wake",
      }
    );
  } catch (error) {
    // Temporary diagnostics. Never log secret values or message contents.
    console.error(
      "Webhook verification diagnostics:",
      getSafeDiagnostics(req, body)
    );

    console.error(
      "Connect event verification failed:",
      error?.message
    );

    return send(
      res,
      error?.code === "invalid_delivery" ? 401 : 503,
      {
        ok: false,
        error: "Event verification failed.",
      }
    );
  }

  try {
    await processEvent(delivery);

    return res.status(204).end();
  } catch (error) {
    console.error("Event processing failed:", {
      code: error?.code,
      message: error?.message,
    });

    if (
      error?.code === "unbound_subscription" ||
      error?.code === "invalid_binding"
    ) {
      return send(res, 403, {
        ok: false,
        error: error.message,
      });
    }

    // Retryable failures must not be acknowledged as successful.
    return send(res, 503, {
      ok: false,
      error: "Event processing failed.",
    });
  }
}
