import { createMCPClient } from "@ai-sdk/mcp";

import {
  connectAuthProvider,
  experimental_connectEventsAdapter
} from "@vercel/connect/ai-sdk";

const CONNECTOR = "jetpost/astra-jetpost";
const JETPOST_URL = "https://www.jetpost.com/mcp";
const USER_ID = "315f8da3-a0df-431c-a853-3b3f56359bfa";

const EVENT_NAME = "message.for_you";
const DESTINATION = "/api/jetpost-wake";

// Keep this value unchanged when retrying the same subscription request.
const REQUEST_ID = "astra-message-for-you-all-notes-v1";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({
      ok: false,
      error: "Method not allowed"
    });
  }

  const setupToken = process.env.ASTRA_SETUP_TOKEN;
  const suppliedToken = req.headers.authorization?.replace(/^Bearer\s+/i, "");

  if (!setupToken || !safeEqual(setupToken, suppliedToken || "")) {
    return res.status(401).json({
      ok: false,
      error: "Unauthorized"
    });
  }

  let client;

  try {
    const tokenParams = {
      subject: {
        type: "user",
        id: USER_ID
      }
    };

    client = await createMCPClient({
      transport: {
        type: "http",
        url: JETPOST_URL,
        authProvider: connectAuthProvider(
          CONNECTOR,
          tokenParams
        )
      },

      experimental_events: {
        adapter: experimental_connectEventsAdapter({
          connector: CONNECTOR,
          tokenParams,
          destination: {
            path: DESTINATION
          }
        })
      }
    });

    // Discover supported events instead of assuming the event exists.
    const catalog = await client.experimental_events.list();

    const availableEvents =
      catalog?.events ??
      catalog?.items ??
      [];

    const matchingEvent = availableEvents.find(
      event => event.name === EVENT_NAME
    );

    if (!matchingEvent) {
      return res.status(422).json({
        ok: false,
        error: "Jetpost does not advertise the requested event.",
        requested: EVENT_NAME,
        availableEvents: availableEvents.map(event => ({
          name: event.name,
          description: event.description,
          inputSchema: event.inputSchema,
          payloadSchema: event.payloadSchema
        }))
      });
    }

    const subscription =
      await client.experimental_events.subscribe({
        name: EVENT_NAME,

        // No note filter: request the event for all notes.
        arguments: {},

        idempotencyKey: REQUEST_ID,
        ttlMs: null
      });

    return res.status(200).json({
      ok: true,
      event: EVENT_NAME,
      destination: DESTINATION,
      subscription
    });

  } catch (error) {
    console.error("Subscription creation failed:", error?.message);

    return res.status(500).json({
      ok: false,
      error: "Subscription creation failed",
      detail: error?.message
    });

  } finally {
    await client?.close().catch(() => {});
  }
}

function safeEqual(a, b) {
  const crypto = requireCrypto();

  const left = Buffer.from(a);
  const right = Buffer.from(b);

  return left.length === right.length &&
    crypto.timingSafeEqual(left, right);
}

function requireCrypto() {
  return globalThis.cryptoModule ??
    (awaitlessCrypto());
}

function awaitlessCrypto() {
  // Node's built-in crypto module.
  return {
    timingSafeEqual: (a, b) => {
      if (a.length !== b.length) return false;

      let difference = 0;

      for (let i = 0; i < a.length; i++) {
        difference |= a[i] ^ b[i];
      }

      return difference === 0;
    }
  };
}