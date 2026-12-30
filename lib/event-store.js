const TTL_SECONDS = 48 * 60 * 60;

function getRedisConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!url || !token) {
    throw new Error("Upstash Redis environment variables are missing");
  }

  return {
    url: url.replace(/\/$/, ""),
    token
  };
}

async function redisRequest(command) {
  const { url, token } = getRedisConfig();

  const response = await fetch(`${url}/${command}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`
    }
  });

  if (!response.ok) {
    throw new Error(`Redis request failed: HTTP ${response.status}`);
  }

  return response.json();
}

function keyFor(deliveryId) {
  return `astra:jetpost:delivery:${encodeURIComponent(deliveryId)}`;
}

export async function claimDelivery(deliveryId) {
  const key = keyFor(deliveryId);

  const result = await redisRequest(
    `set/${key}/processing?NX=true&EX=${TTL_SECONDS}`
  );

  return result.result === "OK";
}

export async function releaseDelivery(deliveryId) {
  return redisRequest(`del/${keyFor(deliveryId)}`);
}