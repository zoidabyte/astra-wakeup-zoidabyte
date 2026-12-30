
import {
  experimental_verifyMcpEvent,
} from "@vercel/connect/mcp";

import { processEvent } from "../lib/process-event.js";

export const config = {
  api: {
    bodyParser: false,
  },
};

export const maxDuration = 60;

const MAX_BYTES = 64 * 1024;

// Explicit production receiver identity for ASTRA.
const CONNECT_VERIFICATION = {
  path: "/api/jetpost-wake",
  projectId: "prj_PDOVGtU3qL7kR8wAQmWiOteGauAJ",
  environment: "production",
  ownerId: "team_MZidWohhqw7BTdcs1vi9W20G",
};

function send(res, status, body) {
  return res.status(status).json(body);
}

async function readBody(req) {
  const chunks = [];
  let total = 0;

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
      Array.isArray(value) ? value.join(", ") : String(value)
    );
  }

  return headers;
}

function hasHeader(req, name) {
  const value = req.headers[name.toLowerCase()];

  if (typeof value === "string") {
    return value.trim().length > 0;
  }

  return Array.isArray(value) && value.length > 0;
}

function getOidcToken(req) {
  const header = req.headers["x-vercel-oidc-token"];

  if (typeof header === "string" && header.trim()) {
    return header.trim();
  }

  if (Array.isArray(header) && header[0]) {
    return String(header[0]).trim();
  }

  return process.env.VERCEL_OIDC_TOKEN || null;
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
      CONNECT_VERIFICATION
    );
  } catch (error) {
    console.error("Connect event verification failed:", {
      name: error?.name ?? null,
      code: error?.code ?? null,
      message: String(
        error?.message ?? "Unknown verification error"
      ).slice(0, 240),

      receiver: {
        host: String(req.headers.host ?? "").slice(0, 160),
        path: (() => {
          try {
            return new URL(
              req.url,
              `https://${req.headers.host ?? "localhost"}`
            ).pathname;
          } catch {
            return "unparseable";
          }
        })(),

        hasAuthorization: hasHeader(req, "authorization"),
        hasVercelOidcToken: hasHeader(
          req,
          "x-vercel-oidc-token"
        ),
        hasVercelRequestId: hasHeader(req, "x-vercel-id"),
      },

      verifier: CONNECT_VERIFICATION,
    });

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
    await processEvent(delivery, getOidcToken(req));

    return res.status(204).end();
  } catch (error) {
    console.error("Event processing failed:", {
      code: error?.code ?? null,
      message: String(
        error?.message ?? "Unknown processing error"
      ).slice(0, 240),
    });

    if (error?.code === "invalid_binding") {
      return send(res, 403, {
        ok: false,
        error: error.message,
      });
    }

    return send(res, 503, {
      ok: false,
      error: "Event processing failed.",
    });
  }
}
