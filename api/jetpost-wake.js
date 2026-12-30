import { experimental_verifyMcpEvent } from "@vercel/connect/mcp";
import { processEvent } from "../lib/process-event.js";

export const config = {
  api: {
    bodyParser: false
  }
};

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({
      ok: false,
      error: "Method not allowed"
    });
  }

  let delivery;

  try {
    delivery = await experimental_verifyMcpEvent(
      new Request(`https://${req.headers.host}${req.url}`, {
        method: "POST",
        headers: req.headers,
        body: await readBody(req)
      }),
      {
        path: "/api/jetpost-wake"
      }
    );
  } catch (error) {
    console.error("Connect event verification failed:", error?.message);

    return res.status(
      error?.code === "invalid_delivery" ? 401 : 503
    ).json({
      ok: false,
      error: "Event verification failed"
    });
  }

  try {
    const result = await processEvent(delivery);

    return res.status(204).end();
  } catch (error) {
    console.error("Event processing failed:", error?.message);

    // A 503 allows the sender to retry rather than losing the event.
    return res.status(503).json({
      ok: false,
      error: "Event processing failed"
    });
  }
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  const maxBytes = 64 * 1024;

  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk);

    total += buffer.length;

    if (total > maxBytes) {
      throw new Error("Payload too large");
    }

    chunks.push(buffer);
  }

  return Buffer.concat(chunks);
}