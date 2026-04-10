import { GoogleGenAI, Type } from "@google/genai";
import type { Scenario } from "../../types";
import {
  buildPromptFromMessages,
  buildProviderMessages,
  buildSpeakerPattern,
} from "./shared";

const schema = {
  type: Type.OBJECT,
  properties: {
    utterance: {
      type: Type.STRING,
      description: "今回の発言（出力言語の自然文）。会議に出す台詞そのもの。",
    },
    next_speaker: {
      type: Type.STRING,
      description: "次の発言者のID。例: commander, drone_op_1 など",
    },
    duration: {
      type: Type.STRING,
      description: "発言にかかる想定時間（秒）",
    },
  },
  required: ["utterance", "next_speaker", "duration"],
};

function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set");
  return new GoogleGenAI({ apiKey });
}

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
    mapContextRole: (role) => (role === "user" ? "system" : "assistant"),
  });
}

// 非ストリーミング（構造化/structured用）
async function callSync({
  messages,
  scenario,
  ollamaEndpoint: _ollamaEndpoint,
}: {
  messages: { role: string; content: string }[];
  scenario?: Scenario;
  ollamaEndpoint?: string;
}) {
  const ai = getGeminiClient();
  const prompt = buildPromptFromMessages(messages);
  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: prompt,
  });
  const text = response.text ?? "";
  if (!text) throw new Error("No text returned from Gemini");
  return text;
}

// ストリーミング

async function* callStream({
  messages,
  scenario,
  ollamaEndpoint: _ollamaEndpoint,
}: {
  messages: { role: string; content: string }[];
  scenario?: Scenario;
  ollamaEndpoint?: string;
}) {
  const ai = getGeminiClient();
  const pattern = buildSpeakerPattern(scenario);
  const scenarioSchema = JSON.parse(JSON.stringify(schema));
  scenarioSchema.properties.next_speaker = {
    type: "string",
    pattern: "^(" + pattern + ")$",
    description: "次に話す登場人物のID",
  };


  // Gemini形式への変換
  const contents = messages
    .filter(
      (m) => m.role === "system" || m.role === "user" || m.role === "assistant"
    )
    .map((m) => {
      // Geminiは "user" or "model" で区別
      let role;
      if (m.role === "system") {
        // Gemini公式ではsystemプロンプト非対応なので先頭user扱いか、または埋め込む
        role = "user";
      } else if (m.role === "user") {
        role = "user";
      } else if (m.role === "assistant") {
        role = "model";
      }
      return {
        role,
        parts: [{ text: m.content }],
      };
    });
  const responseStream = await ai.models.generateContentStream({
    model: "gemini-3-flash-preview",
    contents: contents,
    config: { responseMimeType: "application/json", responseSchema: schema },
  });
  for await (const chunk of responseStream) {
    // console.log("[gemini stream chunk]", chunk.text);
    const text = (chunk as any).text ?? "";
    if (text) yield { text };
  }
}

export default {
  id: "gemini",
  buildMessages,
  callSync,
  callStream,
};
