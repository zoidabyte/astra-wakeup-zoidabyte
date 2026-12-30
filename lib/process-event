import { wakeAgent } from "./wake-agent.js";

// Warm-instance fallback only. Set UPSTASH_REDIS_REST_URL and
// UPSTASH_REDIS_REST_TOKEN in Vercel for durable deduplication
// across cold starts and concurrent instances.
const seenIds = new Map();
const MEMORY_TTL_MS = 24 * 60 * 60 * 1000;

function pruneSeenIds(now) {
  for (const [id, expiresAt] of seenIds.entries()) {
    if (expiresAt <= now) seenIds.delete(id);
  }
}

async function claimWebhookId(webhookId) {
  if (!webhookId) return { claimed: true, store: "none" };

  const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (redisUrl && redisToken) {
    const key = encodeURIComponent(`jetpost:webhook:${webhookId}`);
    const ttlSeconds = 48 * 60 * 60;
    const res = await fetch(`${redisUrl}/set/${key}/1?NX=true&EX=${ttlSeconds}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${redisToken}` }
    });

    if (!res.ok) {
      throw new Error(`Deduplication store error: HTTP ${res.status}`);
    }

    const data = await res.json();
    return { claimed: data.result === "OK", store: "redis" };
  }

  const now = Date.now();
  pruneSeenIds(now);
  if (seenIds.has(webhookId)) {
    return { claimed: false, store: "memory" };
  }

  seenIds.set(webhookId, now + MEMORY_TTL_MS);
  return { claimed: true, store: "memory" };
}

export async function processEvent(payload, { webhookId } = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Invalid event payload");
  }

  const dedupe = await claimWebhookId(webhookId);
  if (!dedupe.claimed) {
    return {
      accepted: true,
      duplicate: true,
      dispatched: false,
      webhookId,
      dedupeStore: dedupe.store
    };
  }

  const receivedKeys = Object.keys(payload);
  const eventType = payload.type ?? payload.event ?? null;
  const messageId =
    payload.message?.id ??
    payload.message_id ??
    payload.messageId ??
    payload.id ??
    null;
  const noteUrl =
    payload.note?.url ??
    payload.note_url ??
    payload.noteUrl ??
    payload.url ??
    null;

  // Safe schema visibility during initial testing (key names only, no content).
  console.log("Verified Jetpost webhook received:", {
    webhookId,
    eventType,
    hasMessageId: Boolean(messageId),
    hasNoteUrl: Boolean(noteUrl),
    receivedKeys
  });

  if (eventType && eventType !== "message.for_you") {
    return {
      accepted: false,
      dispatched: false,
      reason: "unsupported_event_type",
      eventType,
      webhookId,
      dedupeStore: dedupe.store
    };
  }

  const wake = await wakeAgent({
    webhookId,
    event: eventType ?? "unknown",
    messageId,
    noteUrl,
    context: payload.context ?? {}
  });

  return {
    ...wake,
    webhookId,
    dedupeStore: dedupe.store,
    receivedKeys
  };
}
