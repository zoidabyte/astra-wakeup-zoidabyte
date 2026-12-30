import { wakeAgent } from "./wake-agent.js";
import { claimDelivery, releaseDelivery } from "./event-store.js";

export async function processEvent(delivery) {
  if (!delivery || typeof delivery !== "object") {
    throw new Error("Invalid Connect delivery");
  }

  // Lifecycle/control messages are not user messages.
  if (delivery.control) {
    console.log("Connect lifecycle event:", delivery.control.type);
    return {
      accepted: true,
      control: delivery.control.type
    };
  }

  const event = delivery.event;

  if (!event || typeof event !== "object") {
    throw new Error("Missing event in Connect delivery");
  }

  const eventName =
    event.name ??
    event.type ??
    null;

  if (eventName !== "message.for_you") {
    console.log("Ignoring unsupported event:", eventName);

    return {
      accepted: true,
      dispatched: false,
      reason: "unsupported_event",
      eventName
    };
  }

  const deliveryId = delivery.deliveryId;

  if (!deliveryId) {
    throw new Error("Missing Connect delivery ID");
  }

  const claimed = await claimDelivery(deliveryId);

  if (!claimed) {
    console.log("Duplicate delivery ignored:", deliveryId);

    return {
      accepted: true,
      duplicate: true
    };
  }

  try {
    const result = await wakeAgent({
      deliveryId,
      eventName,
      data: event.data ?? {}
    });

    console.log("Gemini handoff completed:", {
      deliveryId,
      targetAgent: result.targetAgent
    });

    return result;

  } catch (error) {
    // Release the claim so a retry can process the failed delivery.
    await releaseDelivery(deliveryId).catch(() => {});
    throw error;
  }
}