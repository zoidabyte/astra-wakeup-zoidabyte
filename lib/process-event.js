
import { wakeAgent } from "./wake-agent.js";

import {
  claimDelivery,
  releaseDelivery,
  getSubscriptionBinding,
} from "./event-store.js";

export async function processEvent(delivery, oidcToken) {
  if (!delivery || typeof delivery !== "object") {
    throw new Error("Invalid Connect delivery.");
  }

  if (delivery.control) {
    console.log(
      "Connect lifecycle event:",
      delivery.control.type
    );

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

  const claimed = await claimDelivery(deliveryId);

  if (!claimed) {
    console.log("Duplicate delivery ignored:", deliveryId);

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

    console.log("Jetpost Gemini reply processing completed:", {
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