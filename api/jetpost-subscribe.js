
import { createMCPClient } from "@ai-sdk/mcp";
import {
  connectAuthProvider,
  experimental_connectEventsAdapter,
  experimental_listEventTypes,
  experimental_subscribe,
} from "@vercel/connect";
import { timingSafeEqual } from "node:crypto";
import {
  pingRedis,
  saveSubscriptionBinding,
} from "../lib/event-store.js";

const CONNECTOR_ID = "scl_TOz2Dsw6awOW9Kp71pYw";
const EVENT_NAME = "message.for_you";
const IDEMPOTENCY_KEY = "astra-message-for-you-all-notes-v1";

function authorized(req) {
  const expected = process.env.ASTRA_SETUP_TOKEN;
  const supplied = req.headers.authorization?.replace(/^Bearer\s+/i, "");

  if (!expected || !supplied) return false;

  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);

  return a.length === b.length && timingSafeEqual(a, b);
}

function send(res, status, body) {
  return res.status(status).json(body);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return send(res, 405, { ok: false, error: "Method not allowed" });
  }

  if (!authorized(req)) {
    return send(res, 401, { ok: false, error: "Unauthorized" });
  }

  const required = [
    "JETPOST_MCP_URL",
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN",
  ];

  const missing = required.filter((key) => !process.env[key]);

  if (missing.length) {
    return send(res, 500, {
      ok: false,
      error: "Missing environment configuration",
      missing,
    });
  }

  let client;

  try {
    await pingRedis();

    client = await createMCPClient({
      transport: {
        type: "http",
        url: process.env.JETPOST_MCP_URL,
        authProvider: connectAuthProvider(),
      },
      adapters: [
        experimental_connectEventsAdapter(),
      ],
    });

    // Discover the actual event catalog.
    const catalog = await experimental_listEventTypes(
      CONNECTOR_ID,
      {}
    );

    const events = catalog?.events ?? catalog?.items ?? [];

    const event = events.find(
      (item) => item.name === EVENT_NAME
    );

    if (!event) {
      return send(res, 422, {
        ok: false,
        error: "Jetpost does not advertise message.for_you in the event catalog.",
        availableEvents: events.map((item) => item.name),
      });
    }

    // Create or retrieve the idempotent subscription.
    const subscription = await experimental_subscribe(
      CONNECTOR_ID,
      {
        eventType: EVENT_NAME,
        arguments: {},
        idempotencyKey: IDEMPOTENCY_KEY,
        ttlMs: null,
      }
    );

    const subscriptionId =
      subscription?.subscriptionId ??
      subscription?.id;

    if (!subscriptionId) {
      return send(res, 502, {
        ok: false,
        error: "Subscription response did not contain a subscription ID.",
        subscription,
      });
    }

    // Store the authorization binding used by the webhook receiver.
    await saveSubscriptionBinding({
      subscriptionId,
      connectorId: CONNECTOR_ID,
      eventType: EVENT_NAME,
      targetAgent: "Gemini",
    });

    return send(res, 200, {
      ok: true,
      message: "Jetpost event subscription created or retrieved.",
      event: EVENT_NAME,
      subscriptionId,
      subscription,
    });
  } catch (error) {
    console.error("Jetpost subscription setup failed:", error);

    return send(res, 500, {
      ok: false,
      error: "Subscription setup failed.",
      detail: error?.message ?? "Unknown error",
    });
  } finally {
    if (client) {
      try {
        await client.close();
      } catch {
        // Ignore cleanup errors.
      }
    }
  }
}
