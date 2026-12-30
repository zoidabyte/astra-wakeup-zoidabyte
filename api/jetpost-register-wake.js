// Temporary setup page. Delete this file once the wake works.
import { timingSafeEqual } from "node:crypto";
import { callJetpostTool } from "../lib/jetpost-mcp.js";

const WAKE_URL =
  "https://astra-wakeup-zoidabyte.vercel.app/api/jetpost-gemini-wake";

const PAGE = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Jetpost wake setup</title>
<style>
  body { font-family: sans-serif; margin: 20px; }
  input, button { font-size: 16px; padding: 10px; margin: 6px 0; width: 100%; box-sizing: border-box; }
  pre { white-space: pre-wrap; word-break: break-all; }
</style>
<h3>Jetpost wake setup</h3>
<input id="token" type="password" placeholder="ASTRA_SETUP_TOKEN" autocomplete="off">
<button data-action="register">1. Register webhook</button>
<button data-action="test">2. Send test</button>
<button data-action="status">Show status</button>
<pre id="out"></pre>
<script>
  const out = document.getElementById("out");
  for (const button of document.querySelectorAll("button")) {
    button.onclick = async () => {
      out.textContent = "Working...";
      try {
        const response = await fetch(location.pathname + "?action=" + button.dataset.action, {
          method: "POST",
          headers: { Authorization: "Bearer " + document.getElementById("token").value.trim() },
        });
        out.textContent = response.status + "\\n" + (await response.text());
      } catch (error) {
        out.textContent = String(error);
      }
    };
  }
</script>`;

// No `agent` argument: these apply to the connector's own agent.
const ACTIONS = {
  register: { url: WAKE_URL, kind: "webhook", focus: "ask", listen: false },
  test: { test: true },
  status: {},
};

function authorized(req) {
  const expected = process.env.ASTRA_SETUP_TOKEN?.trim();
  const supplied = req.headers.authorization
    ?.replace(/^Bearer\s+/i, "")
    .trim();

  if (!expected || !supplied) return false;

  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);

  return a.length === b.length && timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(200).send(PAGE);
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  if (!process.env.ASTRA_SETUP_TOKEN) {
    return res
      .status(500)
      .json({ ok: false, error: "ASTRA_SETUP_TOKEN is not set" });
  }

  if (!authorized(req)) {
    return res.status(401).json({ ok: false, error: "Wrong setup token" });
  }

  const action = new URL(req.url, "https://local").searchParams.get("action");

  if (!Object.hasOwn(ACTIONS, action)) {
    return res.status(400).json({ ok: false, error: "Unknown action" });
  }

  try {
    const result = await callJetpostTool("wake_settings", ACTIONS[action]);

    // May contain the signing secret: return it to you, never log it.
    const text = (result.content ?? [])
      .filter((item) => item.type === "text")
      .map((item) => item.text)
      .join("\n");

    return res
      .status(200)
      .send(text || JSON.stringify(result.structuredContent, null, 2));
  } catch (error) {
    return res.status(502).json({
      ok: false,
      error: String(error?.message ?? "Jetpost call failed").slice(0, 500),
    });
  }
}
