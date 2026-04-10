import OpenAI from "openai";
import type { Scenario } from "../../types";
import type { ChatCompletionMessageParam } from "openai/resources/chat";
import {
  buildProviderMessages,
  buildSpeakerPattern,
} from "./shared";
import { createOpenAIJsonSchema } from "./nextTurnSchema";

function getOpenAIClient() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY is not set");
  return new OpenAI({ apiKey });
}

function toOpenAIMessages(
  messages: Array<{ role: string; content: unknown }>
): ChatCompletionMessageParam[] {
  return messages
    .map((m) => {
      const role =
        m.role === "system" || m.role === "assistant" || m.role === "user"
          ? m.role
          : "user";
      const content = typeof m.content === "string" ? m.content : "";
      return { role, content } as ChatCompletionMessageParam;
    })
    .filter((m) => typeof (m as any).content === "string");
}

// メッセージ変換
function buildMessages({
  npc,
  baseContext,
  disclaimer,
  behavior,
  knowledge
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
  }) as ChatCompletionMessageParam[];
}

// 非ストリーミング（全文テキスト取得）
async function callSync({
  model = "gpt-5-mini",
  messages,
  schema,
  scenario,
  ollamaEndpoint: _ollamaEndpoint,
}: {
  model?: string;
  messages: { role: string; content: string }[];
  schema?: object;
  scenario?: Scenario;
  ollamaEndpoint?: string;
}) {
  const openai = getOpenAIClient();
  const pattern = buildSpeakerPattern(scenario);
  const responseSchema = createOpenAIJsonSchema({
    includeDuration: true,
    speakerPattern: pattern,
  });
  const safeMessages = toOpenAIMessages(messages);
  const response = await openai.chat.completions.create({
    model: model,
    messages: safeMessages,
    response_format: { type: "json_schema", json_schema: responseSchema as any },
    reasoning_effort: "low",
    // max_tokens: 2048,
  });
  const text = response.choices[0]?.message?.content ?? "";
  if (!text) throw new Error("No text returned from OpenAI");
  return text;
}

// ストリーミング（逐次テキスト取得）
async function* callStream({
  model = "gpt-5.1",
  messages,
  scenario,
  ollamaEndpoint: _ollamaEndpoint,
}: {
  model?: string;
  messages: { role: string; content: string }[];
  scenario?: Scenario;
  ollamaEndpoint?: string;
}) {
  const openai = getOpenAIClient();
  const pattern = buildSpeakerPattern(scenario);
  const responseSchema = createOpenAIJsonSchema({
    includeDuration: true,
    speakerPattern: pattern,
  });
  const safeMessages = toOpenAIMessages(messages);

  const response = await openai.chat.completions.create({
    model: model,
    messages: safeMessages,
    response_format: { type: "json_schema", json_schema: responseSchema as any },
    // SDK type is behind API capabilities; keep runtime value and bypass only TS check.
    reasoning_effort: "none" as any,
    stream: true,
  });
  for await (const part of response) {
    const text = part.choices[0]?.delta?.content ?? "";
    // console.log("[openai stream text]", text);
    if (text) yield { text };
  }
}

export default {
  id: "openai",
  buildMessages,
  callSync,
  callStream,
};
