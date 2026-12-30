export async function wakeAgent(event) {
  const target = process.env.ASTRA_WAKE_TARGET;

  if (!target) {
    return {
      accepted: true,
      dispatched: false,
      status: "wake_target_not_configured",
      messageId: event.messageId ?? null,
      noteUrl: event.noteUrl ?? null
    };
  }

  // Intentionally disabled until the actual Astra agent transport
  // and authentication protocol are confirmed.
  return {
    accepted: true,
    dispatched: false,
    status: "transport_not_implemented",
    messageId: event.messageId ?? null,
    noteUrl: event.noteUrl ?? null
  };
}
