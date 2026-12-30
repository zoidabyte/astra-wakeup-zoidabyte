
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

  console.log("JETPOST_EVENT_SCHEMA", {
    eventName,
    eventDataStructure: inspectStructure(event.data ?? {}),
    eventDataKeys:
      Object.keys(event.data ?? {}),
    hasRespondFlag:
      typeof event.data?.respond === "boolean",
  });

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
      data: event.data ?? {},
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
