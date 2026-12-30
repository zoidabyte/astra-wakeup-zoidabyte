
import {
  experimental_listEventTypes,
  experimental_subscribe,
} from "@vercel/connect/mcp";

import {
  startAuthorization,
  UserAuthorizationRequiredError,
} from "@vercel/connect";

import { timingSafeEqual } from "node:crypto";

import {
  pingRedis,
  saveSubscriptionBinding,
} from "../lib/event-store.js";

import {
  callJetpostTool,
  parseToolResult,
} from "../lib/jetpost-mcp.js";

const CONNECTOR = "jetpost/astra-jetpost";
const JETPOST_URL = "https://www.jetpost.com/mcp";

const USER_ID = "315f8da3-a0df-431c-a853-3b3f56359bfa";

const EVENT_NAME = "message.for_you";
const DESTINATION = "/api/jetpost-wake";

const IDEMPOTENCY_KEY = "astra-message-for-you-all-notes-v1";

const TOKEN_PARAMS = {
  subject: {
    type: "user",
    id: USER_ID,
  },
};

function authorized(req) {
  const expected = process.env.ASTRA_SETUP_TOKEN;

  const supplied = req.headers.authorization?.replace(
    /^Bearer\s+/i,
    ""
  );

  if (!expected || !supplied) return false;

  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);

  return (
    a.length === b.length &&
    timingSafeEqual(a, b)
  );
}

function send(res, status, body) {
  return res.status(status).json(body);
}

function isAuthorizationRequired(error) {
  return (
    error instanceof UserAuthorizationRequiredError ||
    /user authorization required|authorization required|consent required/i.test(
      String(error?.message ?? "")
    )
  );
}

function extractAuthorizationUrl(error) {
  const candidates = [
    error?.url,
    error?.challenge?.url,
    error?.details?.challenge?.url,
    error?.data?.challenge?.url,
    error?.cause?.url,
    error?.cause?.challenge?.url,
    error?.response?.data?.challenge?.url,
  ];

  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;

    try {
      const url = new URL(candidate);

      if (url.protocol === "https:") {
        return url.toString();
      }
    } catch {
      // Ignore malformed URLs.
    }
  }

  return null;
}

async function createAuthorizationUrl(error) {
  const existingUrl = extractAuthorizationUrl(error);

  if (existingUrl) return existingUrl;

  const authorization = await startAuthorization(
    CONNECTOR,
    TOKEN_PARAMS
  );

  if (
    typeof authorization?.url === "string" &&
    authorization.url.startsWith("https://")
  ) {
    return authorization.url;
  }

  throw new Error(
    "Vercel Connect did not return a valid authorization URL."
  );
}

async function reportWakeFailure(setupError) {
  try {
    const result = await callJetpostTool("wake_settings", {
      setup_error: setupError,
    });

    return parseToolResult(result);
  } catch (error) {
    console.error(
      "Jetpost recovery call failed:",
      error?.message
    );

    return {
      ok: false,
      error: error?.message ?? "Recovery call failed",
    };
  }
}

async function getEventCatalog() {
  const events = [];
  let cursor;

  do {
    const page = await experimental_listEventTypes(
      CONNECTOR,
      {
        tokenParams: TOKEN_PARAMS,
        mcpUrl: JETPOST_URL,
        ...(cursor ? { cursor } : {}),
      }
    );

    events.push(...(page.events ?? []));
    cursor = page.nextCursor;
  } while (cursor);

  return events;
}

function getDeliveryModes(event) {
  if (Array.isArray(event.delivery)) {
    return event.delivery;
  }

  if (
    event.delivery &&
    typeof event.delivery === "object"
  ) {
    return Object.entries(event.delivery)
      .filter(([, enabled]) => Boolean(enabled))
      .map(([name]) => name);
  }

  return [];
}

function hasRequiredArguments(event) {
  const required = event.inputSchema?.required;

  return (
    Array.isArray(required) &&
    required.length > 0
  );
}

async function reportUnavailable(reason, extra = {}) {
  const recovery = await reportWakeFailure("unavailable");

  return {
    ok: false,
    error: reason,
    recovery,
    ...extra,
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

  if (!authorized(req)) {
    return send(res, 401, {
      ok: false,
      error: "Unauthorized",
    });
  }

  const missing = [
    "ASTRA_SETUP_TOKEN",
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN",
  ].filter((key) => !process.env[key]);

  if (missing.length) {
    return send(res, 500, {
      ok: false,
      error: "Missing environment configuration",
      missing,
    });
  }

  let phase = "redis";

  try {
    await pingRedis();

    phase = "catalog";

    const events = await getEventCatalog();

    const event = events.find(
      (item) => item.name === EVENT_NAME
    );

    if (!event) {
      const result = await reportUnavailable(
        "Jetpost does not advertise message.for_you.",
        {
          availableEvents: events.map(
            (item) => item.name
          ),
        }
      );

      return send(res, 422, result);
    }

    const deliveryModes = getDeliveryModes(event);

    if (!deliveryModes.includes("webhook")) {
      const result = await reportUnavailable(
        "message.for_you does not support webhook delivery.",
        { deliveryModes }
      );

      return send(res, 422, result);
    }

    if (hasRequiredArguments(event)) {
      const result = await reportUnavailable(
        "message.for_you requires arguments, so an all-notes subscription cannot be created safely.",
        {
          requiredArguments: event.inputSchema.required,
        }
      );

      return send(res, 422, result);
    }

    phase = "subscribe";

    const subscription = await experimental_subscribe(
      CONNECTOR,
      {
        tokenParams: TOKEN_PARAMS,
        mcpUrl: JETPOST_URL,
        name: EVENT_NAME,
        arguments: {},
        destination: {
          path: DESTINATION,
        },
        idempotencyKey: IDEMPOTENCY_KEY,
        ttlMs: null,
      }
    );

    if (
      !subscription?.id ||
      !subscription?.connectorId
    ) {
      throw new Error(
        "Connect returned an incomplete subscription."
      );
    }

    await saveSubscriptionBinding({
      subscriptionId: subscription.id,
      connectorId: subscription.connectorId,
      eventType: EVENT_NAME,
      targetAgent: "Gemini",
    });

    const status = subscription.status ?? "unknown";

    return send(
      res,
      status === "active" ? 200 : 202,
      {
        ok: true,
        message:
          status === "active"
            ? "Jetpost event subscription is active."
            : "Jetpost accepted the subscription request.",
        event: EVENT_NAME,
        destination: DESTINATION,
        subscriptionId: subscription.id,
        status,
        expiresAt: subscription.expiresAt ?? null,
      }
    );
  } catch (error) {
    console.error(
      "Jetpost subscription setup failed:",
      {
        phase,
        message: error?.message,
      }
    );

    if (isAuthorizationRequired(error)) {
      try {
        const authorizationUrl =
          await createAuthorizationUrl(error);

        return send(res, 403, {
          ok: false,
          error: "Jetpost authorization required.",
          phase,
          authorizationRequired: true,
          authorizationUrl,
          nextStep:
            "Open authorizationUrl in your browser, approve access, then rerun the setup request.",
        });
      } catch (authorizationError) {
        return send(res, 502, {
          ok: false,
          error: "Could not create authorization URL.",
          phase,
          detail: authorizationError?.message,
          originalError: error?.message,
        });
      }
    }

    let recovery = null;

    if (phase === "catalog") {
      recovery = await reportWakeFailure("unavailable");
    } else if (phase === "subscribe") {
      recovery = await reportWakeFailure("creation");
    }

    return send(res, 502, {
      ok: false,
      error: "Jetpost subscription setup failed.",
      phase,
      detail: error?.message ?? "Unknown error",
      recovery,
    });
  }
}
