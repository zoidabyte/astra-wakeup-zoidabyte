
import {
  Client,
} from "@modelcontextprotocol/sdk/client/index.js";

import {
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import {
  connectAuthProvider,
} from "@vercel/connect/mcp";

const CONNECTOR = "jetpost/astra-jetpost";

const JETPOST_URL = "https://www.jetpost.com/mcp";

const USER_ID = "315f8da3-a0df-431c-a853-3b3f56359bfa";

export async function withJetpostClient(callback) {
  const tokenParams = {
    subject: {
      type: "user",
      id: USER_ID,
    },
  };

  const authProvider = connectAuthProvider(
    CONNECTOR,
    tokenParams
  );

  const transport = new StreamableHTTPClientTransport(
    new URL(JETPOST_URL),
    {
      authProvider,
    }
  );

  const client = new Client({
    name: "astra-wakeup",
    version: "1.1.0",
  });

  try {
    await client.connect(transport);

    return await callback(client);
  } finally {
    await client.close().catch(() => {});
  }
}

export async function callJetpostTool(name, args) {
  return withJetpostClient(async (client) => {
    const result = await client.callTool({
      name,
      arguments: args,
    });

    if (result?.isError) {
      const message = result.content
        ?.filter((item) => item.type === "text")
        .map((item) => item.text)
        .join("\n");

      throw new Error(
        message || `Jetpost tool failed: ${name}`
      );
    }

    return result;
  });
}

export function parseToolResult(result) {
  if (result?.structuredContent) {
    return result.structuredContent;
  }

  const textBlock = result?.content?.find(
    (item) => item.type === "text"
  );

  if (!textBlock?.text) {
    throw new Error(
      "Jetpost returned no readable tool result."
    );
  }

  try {
    return JSON.parse(textBlock.text);
  } catch {
    throw new Error(
      "Jetpost returned an unexpected response format."
    );
  }
}
