import type { Scenario } from "../../types";

type Npc = { id: string; persona: string; name: string };
type BaseContextMessage = {
  role: string;
  content: string;
  who?: string;
  startAt?: number;
  endAt?: number;
};

type BuildProviderMessagesInput = {
  npc: Npc;
  baseContext: BaseContextMessage[];
  disclaimer?: string;
  behavior?: string[];
  knowledge: unknown;
  mapContextRole: (role: string) => "system" | "user" | "assistant";
};

export function buildProviderMessages({
  npc,
  baseContext,
  disclaimer,
  behavior,
  knowledge,
  mapContextRole,
}: BuildProviderMessagesInput) {
  return [
    { role: "system", content: disclaimer },
    { role: "system", content: npc.persona },
    { role: "system", content: behavior?.join("\n") || "" },
    {
      role: "system",
      content:
        "会議進行役は master です。あなたは master の進行と指示に従って発言してください。",
    },
    { role: "system", content: JSON.stringify(knowledge) },
    ...baseContext.map((m) => {
      let timeMs: number | undefined;
      if (typeof m.endAt === "number") timeMs = m.endAt;
      else if (typeof m.startAt === "number") timeMs = m.startAt;

      const timeStr = typeof timeMs === "number" ? safeFormatTimestamp(timeMs) : "";
      const speakerLabel = m.who ? `${m.who}${timeStr ? ` ${timeStr}` : ""}` : "";

      return {
        role: mapContextRole(m.role),
        who: m.who,
        content: `${speakerLabel} の発言：${m.content} ${timeStr ? ` ${timeStr}` : ""}`,
      };
    }),
  ];
}

export function buildPromptFromMessages(
  messages: Array<{ role: string; content: string }>
) {
  const systemPart = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");

  const conversationPart = messages
    .filter((m) => m.role !== "system")
    .map((m) => {
      const roleLabel = m.role === "user" ? "マスター" : "アシスタント";
      return `${roleLabel}: ${m.content}`;
    })
    .join("\n\n");

  return [systemPart, conversationPart].filter(Boolean).join("\n\n");
}

export function buildSpeakerPattern(scenario?: Scenario) {
  const speakerIds = (scenario?.members ?? []).map((m) => m.id);
  return buildSpeakerPatternFromIds(speakerIds);
}

export function buildSpeakerPatternFromIds(speakerIds: string[]) {
  return speakerIds
    .map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
}

function safeFormatTimestamp(ms: number): string {
  try {
    const d = new Date(ms);
    let hours = d.getHours();
    const minutes = d.getMinutes();
    const seconds = d.getSeconds();
    const ampm = hours >= 12 ? "PM" : "AM";
    let hour12 = hours % 12;
    if (hour12 === 0) hour12 = 12;
    const minuteStr = String(minutes).padStart(2, "0");
    const secondStr = String(seconds).padStart(2, "0");
    return `${hour12}:${minuteStr}:${secondStr} ${ampm}`;
  } catch {
    return "";
  }
}
