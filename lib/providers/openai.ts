import OpenAI from "openai";
import type { Scenario } from "../../types";
import type { ChatCompletionMessageParam } from "openai/resources/chat";
import {
  buildProviderMessages,
  buildSpeakerPattern,
} from "./shared";

const schema = {
  name: "NextTurnDirective",
  strict: true,
  schema: {
    type: "object",
    properties: {
      utterance: {
        type: "string",
        description: "今回の発言（出力言語の自然文）。会議に出す台詞そのもの。",
      },
      next_speaker: {
        type: "string",
        description: "次の発言者のID。例: commander, drone_op_1 など",
      },
      duration: {
        type: "string",
        description: "発言にかかる想定時間（秒）",
      }
    },
    required: ["utterance", "next_speaker", "duration"],
    additionalProperties: false,
  },
};

function getOpenAIClient() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY is not set");
  return new OpenAI({ apiKey });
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
  ollamaEndpoint: _ollamaEndpoint,
}: {
  model?: string;
  messages: { role: string; content: string }[];
  schema?: object;
  ollamaEndpoint?: string;
}) {
  const openai = getOpenAIClient();
  const response = await openai.chat.completions.create({
    model: model,
    messages: messages as ChatCompletionMessageParam[],
    response_format: { type: "json_schema", json_schema: schema as any },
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

  const scenarioSchema = JSON.parse(JSON.stringify(schema));
  scenarioSchema.schema.properties.next_speaker = {
    type: "string",
    pattern: "^(" + pattern + ")$",
    description: "次に話す登場人物のID",
  };

  const response = await openai.chat.completions.create({
    model: model,
    messages: messages as ChatCompletionMessageParam[],
    response_format: { type: "json_schema", json_schema: schema as any },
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
