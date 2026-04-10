import { GoogleGenAI, Type } from "@google/genai";
import type { Scenario } from "../../types";
import {
  buildPromptFromMessages,
  buildProviderMessages,
  buildSpeakerPattern,
  buildSpeakerPatternFromIds,
} from "./shared";
import { createGeminiSchema } from "./nextTurnSchema";

const DEFAULT_GEMINI_MODEL = "gemini-3-flash-preview";
const GEMINI_FALLBACK_MODELS = [
  "gemini-3-flash-preview",
  "gemini-2.5-pro",
  "gemini-2.5-flash",
];

function isModelNotFoundError(err: any): boolean {
  const msg =
    String(err?.message ?? "") +
    " " +
    String(err?.cause ?? "") +
    " " +
    String(err?.error?.message ?? "");
  return /404|NOT_FOUND|is not found/i.test(msg);
}

async function generateWithFallback<T>(
  primaryModel: string,
  run: (model: string) => Promise<T>
): Promise<T> {
  const models = [primaryModel, ...GEMINI_FALLBACK_MODELS].filter(
    (m, i, arr) => m && arr.indexOf(m) === i
  );

  let lastErr: any;
  for (const candidate of models) {
    try {
      return await run(candidate);
    } catch (err: any) {
      lastErr = err;
      if (!isModelNotFoundError(err)) throw err;
    }
  }
  throw lastErr;
}

function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set");
  return new GoogleGenAI({ apiKey });
}

async function extractGeminiText(response: any): Promise<string> {
  const direct = response?.text;
  if (typeof direct === "string" && direct.trim()) return direct;
  if (typeof direct === "function") {
    try {
      const called = await direct.call(response);
      if (typeof called === "string" && called.trim()) return called;
    } catch {}
  }

  const partsText = (response?.candidates ?? [])
    .flatMap((c: any) => c?.content?.parts ?? [])
    .map((p: any) => (typeof p?.text === "string" ? p.text : ""))
    .filter(Boolean)
    .join("");
  if (partsText.trim()) return partsText;

  const outputText = response?.candidates?.[0]?.output_text;
  if (typeof outputText === "string" && outputText.trim()) return outputText;

  return "";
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
  model = DEFAULT_GEMINI_MODEL,
  messages,
  scenario,
  ollamaEndpoint: _ollamaEndpoint,
  allowedNextSpeakers,
}: {
  model?: string;
  messages: { role: string; content: string }[];
  scenario?: Scenario;
  ollamaEndpoint?: string;
  allowedNextSpeakers?: string[];
}) {
  const ai = getGeminiClient();
  const pattern =
    Array.isArray(allowedNextSpeakers) && allowedNextSpeakers.length > 0
      ? buildSpeakerPatternFromIds(allowedNextSpeakers)
      : buildSpeakerPattern(scenario);
  const responseSchema = createGeminiSchema(Type, {
    includeDuration: true,
    speakerPattern: pattern,
  });
  const prompt = buildPromptFromMessages(messages);
  const response = await generateWithFallback(model, async (candidateModel) => {
    return ai.models.generateContent({
      model: candidateModel,
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: responseSchema as any,
      },
    });
  });
  const text = await extractGeminiText(response);
  if (!text) {
    const reason = response?.candidates?.[0]?.finishReason ?? "unknown";
    throw new Error(`No text returned from Gemini (finishReason=${reason})`);
  }
  return text;
}

// ストリーミング

async function* callStream({
  model = DEFAULT_GEMINI_MODEL,
  messages,
  scenario,
  ollamaEndpoint: _ollamaEndpoint,
  allowedNextSpeakers,
}: {
  model?: string;
  messages: { role: string; content: string }[];
  scenario?: Scenario;
  ollamaEndpoint?: string;
  allowedNextSpeakers?: string[];
}) {
  const ai = getGeminiClient();
  const pattern =
    Array.isArray(allowedNextSpeakers) && allowedNextSpeakers.length > 0
      ? buildSpeakerPatternFromIds(allowedNextSpeakers)
      : buildSpeakerPattern(scenario);
  const scenarioSchema = createGeminiSchema(Type, {
    includeDuration: true,
    speakerPattern: pattern,
  });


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
  const responseStream = await generateWithFallback(model, async (candidateModel) =>
    ai.models.generateContentStream({
      model: candidateModel,
      contents: contents,
      config: {
        responseMimeType: "application/json",
        responseSchema: scenarioSchema as any,
      },
    })
  );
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
