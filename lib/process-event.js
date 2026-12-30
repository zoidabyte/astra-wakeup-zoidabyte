import { wakeAgent } from "./wake-agent.js";

import {
  claimDelivery,
  releaseDelivery,
  getSubscriptionBinding,
} from "./event-store.js";

function inspectStructure(value, depth = 0) {
  if (depth > 6 || value === null) {
    return typeof value;
  }

  if (Array.isArray(value)) {
    return {
      type: "array",
      length: value.length,
      sample: value.length
        ? inspectStructure(value[0], depth + 1)
        : null,
    };
  }

  if (typeof value !== "object") {
    return typeof value;
  }

  const result = {};

  for (const [key, child] of Object.entries(value)) {
    result[key] = inspectStructure(child, depth + 1);
  }

  return result;
}

// Hides the confirmation code so it never reaches the logs.
function redactCode(text, code) {
  if (typeof code !== "string" || !code) {
    return text;
  }

  return text.split(code).join("[CODE]");
}

function extractDiagnosticCandidates(eventData) {
  const textFields = [
    eventData?.cause,
    eventData?.confirm,
    eventData?.instructions,
  ].filter((value) => typeof value === "string");

  const joinedText = textFields.join("\n");

  const instructions =
    typeof eventData?.instructions === "string"
      ? eventData.instructions
      : "";

  return {
    instructionLength: instructions.length,

    instructions: redactCode(
      instructions,
      eventData?.confirm
    ).slice(0, 600),

    noteUrlCandidates:
      joinedText.match(
        /https?:\/\/www\.jetpost\.com\/notes\/[^\s)\]}>,"']+/gi
      ) ?? [],

    messageIdCandidates:
      joinedText.match(/\bm_[A-Za-z0-9_-]{8,}\b/g) ?? [],

    causePreview:
      String(eventData?.cause ?? "").slice(0, 120),

    hasConfirm:
      typeof eventData?.confirm === "string",
  };
}

export async function processEvent(delivery, oidcToken) {
  if (!delivery || typeof delivery !== "object") {
    throw new Error("Invalid Connect delivery.");
  }

  if (delivery.control) {
    console.log("Connect lifecycle event:", {
      type: delivery.control.type,
    });

    return {
      accepted: true,
      control: delivery.control.type,
    };
  }

  const event = delivery.event;

  if (!event || typeof event !== "object") {
    throw new Error("Missing event payload.");
  }

  const eventName = event.name ?? event.type ?? null;

  if (eventName !== "message.for_you") {
    return {
      accepted: true,
      dispatched: false,
      reason: "unsupported_event",
      eventName,
    };
  }

  const deliveryId = delivery.deliveryId;
  const subscriptionId = delivery.subscriptionId;
  const sourceConnectorId = delivery.source?.connectorId;

  if (!deliveryId || !subscriptionId || !sourceConnectorId) {
    throw new Error(
      "Delivery is missing required Connect identifiers."
    );
  }

  const binding = await getSubscriptionBinding(subscriptionId);

  if (!binding) {
    const error = new Error(
      "Subscription binding is not available yet."
    );
    error.code = "unbound_subscription";
    throw error;
  }

  if (
    binding.subscriptionId !== subscriptionId ||
    binding.connectorId !== sourceConnectorId ||
    binding.eventType !== eventName
  ) {
    const error = new Error(
      "Delivery does not match the saved subscription binding."
    );
    error.code = "invalid_binding";
    throw error;
  }

  const eventData = event.data ?? {};

  console.log("JETPOST_EVENT_SCHEMA", {
    eventName,
    eventDataStructure: inspectStructure(eventData),
    eventDataKeys: Object.keys(eventData),
    hasRespondFlag:
      typeof eventData.respond === "boolean",
  });

  console.log(
    "JETPOST_EVENT_DIAGNOSTICS",
    extractDiagnosticCandidates(eventData)
  );

  const claimed = await claimDelivery(deliveryId);

  if (!claimed) {
    return {
      accepted: true,
      duplicate: true,
    };
  }

  try {
    const result = await wakeAgent({
      deliveryId,
      data: eventData,
      oidcToken,
    });

    console.log("Jetpost processing completed:", {
      deliveryId,
      dispatched: result.dispatched === true,
      reason: result.reason ?? null,
    });

    return result;
  } catch (error) {
    await releaseDelivery(deliveryId).catch(() => {});
    throw error;
  }
}
