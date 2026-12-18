export type RvActivity = "chat" | "training" | "dreaming" | `${"rv" | "telepathy"}/${"blind" | "reveal" | "post_chat"}`;

export function rvActivityFor(input: {
  operationId?: string;
  operationKind?: string;
  streamWorkflowContext?: string;
  rvActivity?: RvActivity;
}): RvActivity | undefined {
  const id = input.operationId ?? "";
  if (id.startsWith("monitor.") || id.startsWith("judge.") || id === "post-reveal.monitor") return;
  if (id.startsWith("dreaming.")) return "dreaming";
  if (input.streamWorkflowContext === "training" || input.operationKind === "training_blind_viewer") return "training";
  if (input.rvActivity) return input.rvActivity;
  if (id === "chat.conversation") return "chat";
  if (id.startsWith("session.telepathic")) return "telepathy/blind";
  if (["session.rcp", "session.rv-lite", "session.custom", "chat.manual-rv"].includes(id)) return "rv/blind";
}
