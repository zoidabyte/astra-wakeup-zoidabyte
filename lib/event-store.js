
const DELIVERY_TTL_SECONDS = 48 * 60 * 60;

function getRedisConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!url || !token) {
    throw new Error("Upstash Redis environment variables are missing.");
  }

  return {
    url: url.replace(/\/$/, ""),
    token,
  };
}

async function redisRequest(command) {
  const { url, token } = getRedisConfig();

  if (!Array.isArray(command) || command.length === 0) {
    throw new Error("Invalid Redis command.");
  }

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });

  const raw = await response.text();

  if (!response.ok) {
    throw new Error(
      `Redis request failed: HTTP ${response.status}: ${raw.slice(0, 300)}`
    );
  }

  let result;

  try {
    result = JSON.parse(raw);
  } catch {
    throw new Error("Redis returned an invalid JSON response.");
  }

  if (result?.error) {
    throw new Error(`Redis error: ${result.error}`);
  }

  return result;
}

function deliveryKey(deliveryId) {
  return `astra:jetpost:delivery:${deliveryId}`;
}

function subscriptionKey(subscriptionId) {
  return `astra:jetpost:subscription:${subscriptionId}`;
}

export async function pingRedis() {
  const result = await redisRequest(["PING"]);

  if (result.result !== "PONG") {
    throw new Error("Redis health check failed.");
  }

  return true;
}

export async function saveSubscriptionBinding(binding) {
  if (
    !binding?.subscriptionId ||
    !binding?.connectorId ||
    !binding?.eventType ||
    !binding?.targetAgent
  ) {
    throw new Error("Incomplete subscription binding.");
  }

  const result = await redisRequest([
    "SET",
    subscriptionKey(binding.subscriptionId),
    JSON.stringify(binding),
  ]);

  if (result.result !== "OK") {
    throw new Error("Could not save subscription binding.");
  }

  return true;
}

export async function getSubscriptionBinding(subscriptionId) {
  if (!subscriptionId) {
    throw new Error("Missing subscription ID.");
  }

  const result = await redisRequest([
    "GET",
    subscriptionKey(subscriptionId),
  ]);

  if (result.result == null) {
    return null;
  }

  try {
    return JSON.parse(result.result);
  } catch {
    throw new Error("Stored subscription binding is invalid.");
  }
}

export async function claimDelivery(deliveryId) {
  if (!deliveryId) {
    throw new Error("Missing delivery ID.");
  }

  const result = await redisRequest([
    "SET",
    deliveryKey(deliveryId),
    "processing",
    "NX",
    "EX",
    DELIVERY_TTL_SECONDS,
  ]);

  return result.result === "OK";
}

export async function releaseDelivery(deliveryId) {
  if (!deliveryId) return false;

  await redisRequest([
    "DEL",
    deliveryKey(deliveryId),
  ]);

  return true;
}
