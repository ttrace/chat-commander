import { Provider } from "./index";
import type { Scenario } from "../../types";
import {
  buildPromptFromMessages,
  buildProviderMessages,
  buildSpeakerPattern,
  buildSpeakerPatternFromIds,
} from "./shared";
import { createJsonSchema } from "./nextTurnSchema";

// メッセージ変換
function buildMessages({
  npc,
  baseContext,
  disclaimer,
  behavior,
  knowledge,
}: {
  npc: { id: string; persona: string; name: string };
  baseContext: Array<{ role: string; content: string; who?: string }>;
  disclaimer?: string;
  behavior?: [];
  knowledge: JSON;
}) {
  return buildProviderMessages({
    npc,
    baseContext,
    disclaimer,
    behavior,
    knowledge,
    mapContextRole: (role) => (role === "user" ? "user" : "assistant"),
  });
}

async function callSync({
  model = "gemmma3:4b",
  messages,
  scenario,
  ollamaEndpoint,
  allowedNextSpeakers,
}: {
  model?: string;
  messages: { role: string; content: string }[];
  scenario?: Scenario;
  ollamaEndpoint?: string;
  allowedNextSpeakers?: string[];
}): Promise<string> {
  const prompt = buildPromptFromMessages(messages);
  const endpoint = normalizeOllamaEndpoint(ollamaEndpoint ?? process.env.OLLAMA_API_ENDPOINT);
  if (!endpoint) throw new Error("OLLAMA_API_ENDPOINT is not set");
  const pattern =
    Array.isArray(allowedNextSpeakers) && allowedNextSpeakers.length > 0
      ? buildSpeakerPatternFromIds(allowedNextSpeakers)
      : buildSpeakerPattern(scenario);
  const responseSchema = createJsonSchema({
    includeDuration: true,
    speakerPattern: pattern,
  });

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      prompt,
      format: responseSchema,
      stream: false,
    }),
  });
  if (!response.ok)
    throw new Error(
      `Ollama API error: ${response.status} ${response.statusText}`
    );

  const parsed = await response.json();
  return String(parsed?.response ?? "");
}

async function* callStream({
  model,
  messages,
  scenario,
  ollamaEndpoint,
  allowedNextSpeakers,
}: {
  model?: string;
  messages: { role: string; content: string }[];
  scenario?: Scenario;
  ollamaEndpoint?: string;
  allowedNextSpeakers?: string[];
}) {
  const endpoint = normalizeOllamaEndpoint(
    ollamaEndpoint ?? process.env.OLLAMA_API_ENDPOINT ?? "http://localhost:11434/api/generate"
  );

  // console.log("[OpenAI callStream] model:", model);
  const pattern =
    Array.isArray(allowedNextSpeakers) && allowedNextSpeakers.length > 0
      ? buildSpeakerPatternFromIds(allowedNextSpeakers)
      : buildSpeakerPattern(scenario);
  const scenarioSchema = createJsonSchema({
    includeDuration: false,
    speakerPattern: pattern,
  });

  const prompt = buildPromptFromMessages(messages);
  // console.log(`[ollama] callStream model=${model} prompt=`, prompt);
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: model ?? "gemma3:4b", // 未指定時のみデフォルト
      prompt,
      format: scenarioSchema,
      stream: true,
    }),
  });

  // console.log("[ollama] response:", response);

  if (!response.body) throw new Error("No response body from Ollama");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    // console.log("[ollama] chunk:", buffer);
    // 1行ごと（\n区切り）でパース
    let lines = buffer.split("\n");
    buffer = lines.pop() || ""; // 未完結の行は次回へ保持

    for (const line of lines) {
      // console.log("[ollama] line:", line); // デバッグ用 ollamaの生データ確認
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        if (obj.response) yield { text: obj.response };
      } catch (e) {
        // 必要に応じてエラー処理
      }
    }
  }
  // 念のため残バッファ処理
  if (buffer.trim()) {
    try {
      const obj = JSON.parse(buffer);
      if (obj.text) yield { text: obj.text };
    } catch {}
  }
}

const ollama: Provider = {
  id: "ollama",
  buildMessages,
  callSync,
  callStream,
};

export default ollama;

function normalizeOllamaEndpoint(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return "";
  if (value.endsWith("/api/generate")) return value;
  if (value.endsWith("/")) return `${value}api/generate`;
  return `${value}/api/generate`;
}
