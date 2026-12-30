import {
  callJetpostTool,
  parseToolResult
} from "./jetpost-mcp.js";

export async function wakeAgent(event) {
  const data = event.data ?? {};

  const reference = extractReferences(data);

  if (!reference.noteId && !reference.noteUrl &&
      !reference.messageUrl) {
    throw new Error("Event does not contain a usable note reference");
  }

  const noteReference =
    reference.noteUrl ??
    reference.noteId ??
    reference.messageUrl;

  const noteResult = await callJetpostTool("get_note", {
    id: noteReference,
    ...(reference.messageId
      ? { message_id: reference.messageId }
      : {})
  });

  const note = parseToolResult(noteResult);

  const agents = Array.isArray(note.agents)
    ? note.agents
    : [];

  const gemini = agents.find(agent =>
    /gemini/i.test(agent.name ?? "")
  );

  if (!gemini) {
    throw new Error(
      "No Gemini agent is available in this note's agent list"
    );
  }

  const messageId =
    reference.messageId ??
    note.message?.id ??
    null;

  const comment = [
    "ASTRA handoff: A new message-for-you event was received.",
    "Please read the triggering message and respond directly in this note."
  ].join("\n\n");

  const commentArgs = {
    id: noteReference,
    markdown: comment,
    primary: "agent",
    mention: [gemini.name]
  };

  if (messageId) {
    commentArgs.reply_to = messageId;
  }

  const commentResult = await callJetpostTool(
    "add_comment",
    commentArgs
  );

  return {
    accepted: true,
    dispatched: true,
    targetAgent: gemini.name,
    noteReference,
    messageId,
    comment: parseToolResult(commentResult)
  };
}

function extractReferences(data) {
  const result = {
    noteId: null,
    noteUrl: null,
    messageId: null,
    messageUrl: null
  };

  function visit(value, depth = 0) {
    if (!value || typeof value !== "object" || depth > 5) {
      return;
    }

    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }

    result.noteId ??=
      value.note_id ??
      value.noteId ??
      value.note?.id ??
      null;

    result.noteUrl ??=
      value.note_url ??
      value.noteUrl ??
      value.note?.url ??
      null;

    result.messageId ??=
      value.message_id ??
      value.messageId ??
      value.message?.id ??
      null;

    result.messageUrl ??=
      value.message_url ??
      value.messageUrl ??
      value.message?.url ??
      null;

    for (const child of Object.values(value)) {
      if (child && typeof child === "object") {
        visit(child, depth + 1);
      }
    }
  }

  visit(data);

  return result;
}