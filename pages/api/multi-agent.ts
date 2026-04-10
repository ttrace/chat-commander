// pages/api/multi-agent.ts

import type { NextApiRequest, NextApiResponse } from "next";
import Ajv from "ajv";
import { PROVIDERS, Provider } from "../../lib/providers/index";
import { createJsonSchema } from "../../lib/providers/nextTurnSchema";
import { buildSpeakerPatternFromIds } from "../../lib/providers/shared";
import type { Member, Scenario } from "../../types";

const ajv = new Ajv();
function escapeRegex(str: string) {
  return str.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
}

// ヘルパー: バッファから最初のJSONオブジェクトを抽出する。対応する '}' を正しく探す
function extractFirstJsonObject(
  buffer: string
): { jsonStr: string; endIndex: number } | null {
  const start = buffer.indexOf("{");
  if (start === -1) return null;

  let inString = false;
  let escape = false;
  let depth = 0;
  for (let i = start; i < buffer.length; i++) {
    const ch = buffer[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\") {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        const jsonStr = buffer.substring(start, i + 1);
        return { jsonStr, endIndex: i + 1 };
      }
    }
  }
  return null; // 未完
}

// utterance の値部の先頭インデックスを探す（値の先頭、開きquoteの次の位置を返す）
function findUtteranceValueStart(buffer: string): number {
  const m = buffer.match(/"utterance"\s*:\s*"/);
  if (!m) return -1;
  const idx = m.index!;
  const matchStr = m[0];
  return idx + matchStr.length; // 開きquoteの次の位置
}

// startIndex から閉じの unescaped quote を探す
function findClosingQuote(buffer: string, startIndex: number): number | null {
  let escaped = false;
  for (let i = startIndex; i < buffer.length; i++) {
    const ch = buffer[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      return i;
    }
  }
  return null;
}

// 部分文字列を可能な限り安全に unescape する
function unescapePartialString(s: string): string {
  try {
    // 完全なリテラルなら JSON.parse が使える
    return JSON.parse('"' + s.replace(/"/g, '\\"') + '"');
  } catch {
    return s.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
}

function parseDurationValue(v: any): number | undefined {
  if (v == null) return undefined;
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const m = v.match(/[\d.]+/);
    if (m) return Number(m[0]);
  }
  return undefined;
}

function parseGoalScoreValue(v: any): number | undefined {
  if (v == null) return undefined;
  if (typeof v === "number" && Number.isFinite(v)) {
    return Math.max(0, Math.min(100, v));
  }
  if (typeof v === "string") {
    const m = v.match(/[\d.]+/);
    if (m) {
      const n = Number(m[0]);
      if (Number.isFinite(n)) return Math.max(0, Math.min(100, n));
    }
  }
  return undefined;
}

function parseStructuredFromText(raw: string): any | null {
  if (!raw) return null;
  const text = raw.replace(/```json(l)?\s*/g, "").replace(/```/g, "");
  const extracted = extractFirstJsonObject(text);
  if (!extracted) return null;
  try {
    return JSON.parse(extracted.jsonStr);
  } catch {
    return null;
  }
}

function normalizeNextSpeakers(value: any): string[] {
  if (Array.isArray(value)) {
    return value
      .map((v) => String(v || "").trim())
      .filter(Boolean)
      .slice(0, 2);
  }
  if (typeof value === "string" && value.trim()) {
    return [value.trim()];
  }
  return [];
}

function resolveMinTurnsBeforeTerminal(scenario: any): number {
  const raw = scenario?.auto_run?.min_turns_before_terminal;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(1, Math.min(100, Math.floor(raw)));
  }
  return 3;
}

function finalizeNextSpeakersByGoal(
  nextSpeakers: string[],
  goalScore?: number,
  currentTurn?: number,
  minTurnsBeforeTerminal: number = 3
): string[] {
  if (
    typeof goalScore === "number" &&
    (goalScore >= 100 || goalScore <= 0) &&
    typeof currentTurn === "number" &&
    currentTurn >= minTurnsBeforeTerminal
  ) {
    return [];
  }
  return nextSpeakers;
}

function resolveTimelineOriginMs(scenario: any): number | undefined {
  const raw =
    scenario?.timeline?.origin ??
    scenario?.timeline_start ??
    scenario?.timeline?.start;

  if (raw == null) return undefined;
  if (typeof raw === "number") return raw > 1e12 ? raw : raw * 1000;
  if (typeof raw === "string") {
    const parsed = Date.parse(raw);
    if (!isNaN(parsed)) return parsed;
  }
  return undefined;
}

function resolveAllowedNextSpeakers(scenario: any, npcId: string): string[] {
  const memberIds = Array.isArray(scenario?.members)
    ? (scenario.members as Array<{ id: string }>).map((m) => String(m.id))
    : [];
  const memberIdsWithoutSelf = memberIds.filter((id) => id !== npcId);
  const allowedRaw = scenario?.communication?.edges?.[npcId];

  if (Array.isArray(allowedRaw) && allowedRaw.length > 0) {
    const filtered = allowedRaw
      .map((v: any) => String(v).trim())
      .filter(Boolean)
      .filter((id: string) => id === "player" || memberIdsWithoutSelf.includes(id))
      .filter((id: string) => id !== npcId);
    return Array.from(new Set(filtered));
  }

  return memberIdsWithoutSelf;
}

type TimelineAction = {
  type?: string;
  actor?: string;
  to?: string;
  content?: string;
  instruction?: string;
  eventText?: string;
  directiveId?: string;
};

function resolveTimelineActionsForNpc(
  timelineActions: any,
  npcId: string
): TimelineAction[] {
  if (!Array.isArray(timelineActions)) return [];
  return timelineActions
    .filter((a) => a && typeof a === "object")
    .map((a) => ({
      type: typeof a.type === "string" ? a.type.trim() : undefined,
      actor: typeof a.actor === "string" ? a.actor.trim() : undefined,
      to: typeof a.to === "string" ? a.to.trim() : undefined,
      content: typeof a.content === "string" ? a.content.trim() : undefined,
      instruction:
        typeof a.instruction === "string" ? a.instruction.trim() : undefined,
      eventText:
        typeof a.eventText === "string" ? a.eventText.trim() : undefined,
      directiveId:
        typeof a.directiveId === "string" ? a.directiveId.trim() : undefined,
    }))
    .filter((a) => !a.actor || a.actor === npcId);
}

function buildTimelineActionInstruction(
  npcId: string,
  actions: TimelineAction[]
): string | null {
  if (!Array.isArray(actions) || actions.length === 0) return null;
  const directiveId =
    actions
      .map((a) =>
        typeof a.directiveId === "string" && a.directiveId.trim()
          ? a.directiveId.trim()
          : ""
      )
      .find(Boolean) ?? "42";
  const effectiveEvent =
    actions
      .map((a) => (typeof a.eventText === "string" ? a.eventText.trim() : ""))
      .find(Boolean) ?? "";

  const taskText =
    effectiveEvent ||
    actions
      .map((a) => [a.content, a.instruction].filter(Boolean).join(" / "))
      .find((s) => s.length > 0) ||
    "与えられたイベント内容を実行せよ。";

  return [
    `状況が変化しました。あなたは npc:${npcId} です。`,
    `以前のタスクは破棄して、新たな状況に対応してください。`,
    `今ターンの唯一のタスク: ${taskText}`,
    `可能なら applied_directive_id="${directiveId}" を出力に含めてください。`,
  ].join("\n");
}

function buildTurnTakingInstruction(
  npcId: string,
  allowedNextSpeakers: string[],
  context: any[]
): string {
  const allowed = Array.from(new Set((allowedNextSpeakers || []).filter(Boolean)));
  const recentNpc = [...(Array.isArray(context) ? context : [])]
    .reverse()
    .find(
      (m) =>
        typeof m?.who === "string" &&
        m.who.startsWith("npc:") &&
        m.who !== `npc:${npcId}`
    );
  const recentNpcId =
    typeof recentNpc?.who === "string" ? recentNpc.who.replace(/^npc:/, "") : "";

  const rotationRule =
    allowed.length <= 1
      ? "候補が1人しかいない場合を除き、同一相手との1対1往復を続けないでください。"
      : `next_speakers は候補 [${allowed.join(
          ", "
        )}] から優先順で最大2人を選び、同一相手との1対1往復を連続させないでください。`;

  const recentRule = recentNpcId
    ? `直近の他発話者は ${recentNpcId} です。可能なら別の候補へ会話を回してください。`
    : "会話は複数参加者へ分散するように回してください。";

  return [
    "会議進行ルール:",
    rotationRule,
    recentRule,
    "タスク上の必須宛先がある場合のみ、その宛先を優先して構いません。",
  ].join("\n");
}

function sseWrite(res: NextApiResponse, obj: any) {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

const INTER_TURN_GAP_MS = 5000;

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const {
    backend,
    npcIds = [],
    rounds = 1,
    context = [],
    messages: requestMessages = [],
    scenario,
    reasoningEfforts = {},
    structured,
    model,
    ollamaEndpoint,
    streamingEnabled = true,
    timelineActions = [],
  } = req.body as any;

  if (!backend || !(backend in PROVIDERS)) {
    res
      .status(400)
      .json({ error: "backend must be one of: openai, gemini, ollama" });
    return;
  }

  if (!Array.isArray(npcIds) || npcIds.length === 0) {
    res.status(400).json({ error: "npcIds required" });
    return;
  }

  const npcPattern = (scenario?.members ?? []).map((m: Member) => m.id);
  console.log("scenario", scenario.title, "npcPattern", npcPattern);

  const useStreaming = Boolean(streamingEnabled);
  const bufferedEvents: any[] = [];
  const emit = (obj: any) => {
    if (useStreaming) sseWrite(res, obj);
    else bufferedEvents.push(obj);
  };

  if (useStreaming) {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
  }

  // timeline base (reference) for this request
  // Prefer timeline.origin and resolve once per request.
  let timelineBaseMs = Date.now();
  try {
    const originMs = resolveTimelineOriginMs(scenario);
    if (typeof originMs === "number") timelineBaseMs = originMs;
  } catch (e) {
    // fallback: Date.now()
    timelineBaseMs = Date.now();
  }
  let cumulativeMs = 0;
  let emittedTurnCount = 0;
  const minTurnsBeforeTerminal = resolveMinTurnsBeforeTerminal(scenario);
  // send timeline start event so clients can initialize startAt
  emit({
    type: "timeline_start",
    start_ms: timelineBaseMs,
    start_offset_s: 0,
  });

  // const xmlString = loadScenarioXML(scenario || "op_damascus_suburb.xml");
  const baseContext = Array.isArray(context) ? context.slice() : [];

  const backendKey = backend as keyof typeof PROVIDERS;
  try {
    for (let r = 0; r < rounds; r++) {
      for (const id of npcIds) {
        const npc = scenario.members.find((n: Member) => n.id === id);
        // console.log("[multi-agent] Processing npcId=", npc, id);
        if (!npc) continue;

        // Use member-specific backend/model if available, else fallback to global defaults
        const memberBackend = npc.backend ?? backend;
        const memberModel = npc.model ?? model;

        if (!(memberBackend in PROVIDERS)) {
          emit({
            type: "error",
            agentId: id,
            name: npc.name,
            message: `Unsupported backend: ${memberBackend}`,
          });
          continue;
        }

        const provider: Provider = PROVIDERS[memberBackend];
        const actionsForNpc = resolveTimelineActionsForNpc(timelineActions, id);
        const requiredDirectiveId =
          actionsForNpc
            .map((a) =>
              typeof a.directiveId === "string" && a.directiveId.trim()
                ? a.directiveId.trim()
                : ""
            )
            .find(Boolean) || undefined;

        let messagesForBackend;
        const disclaimer = scenario?.disclaimer;
        const behavior = scenario?.behavior;
        const excludeKeys = ["disclaimer", "behavior", "timeline"];
        const sanitizedMembers = (scenario.members ?? []).map(
          ({ persona, ...rest }: Member) => rest
        );

        // scenarioのその他のキーを抽出（membersは除外）
        const otherEntries = Object.entries(scenario).filter(
          ([key]) => !excludeKeys.includes(key) && key !== "members"
        );

        // knowledgeオブジェクトを生成
        const knowledge = Object.fromEntries(otherEntries);

        // membersにpersona削除版をセット
        knowledge.members = sanitizedMembers;

        console.log("[buildMessages] Disclaimer", disclaimer);
        messagesForBackend = provider.buildMessages({
          npc,
          baseContext,
          disclaimer,
          behavior,
          knowledge,
        });

        const allowedNextSpeakers = resolveAllowedNextSpeakers(scenario, id);
        const allowedPattern = buildSpeakerPatternFromIds(allowedNextSpeakers);
        const nextTurnSchema = createJsonSchema({
          includeDuration: true,
          includeGoalScore: true,
          speakerPattern: allowedPattern,
          withMeta: true,
          requireAppliedDirectiveId: false,
          appliedDirectiveId: requiredDirectiveId,
        });

        // if (structured) {
        const missionGoal = scenario?.mission?.objective?.goal;
        const goalInstruction =
          typeof missionGoal === "string" && missionGoal.trim()
            ? `任務目標(goal): ${missionGoal}\ngoal_achievement_score_pct はこの goal への到達度を 0-100 の数値で返してください。`
            : "goal_achievement_score_pct は mission.objective への到達度を 0-100 の数値で返してください。";

        const jsonInstruction = `出力は必ずJSONLで、完全なJSON形式で返してください。
        スキーマ:\n${JSON.stringify(nextTurnSchema, null, 2)}
        ${goalInstruction}
        余計な説明やコードブロックは含めないでください。`;

        const timelineActionInstruction = buildTimelineActionInstruction(
          id,
          actionsForNpc
        );
        const turnTakingInstruction = buildTurnTakingInstruction(
          id,
          allowedNextSpeakers,
          baseContext
        );

        const messagesWithJson = [
          ...messagesForBackend,
          { role: "system", content: turnTakingInstruction },
          { role: "system", content: jsonInstruction },
          ...(timelineActionInstruction
            ? [{ role: "system", content: timelineActionInstruction }]
            : []),
        ];

        // 例: npcループ内でメッセージ生成直後
        console.log(
          `[multi-agent sending] npcId=${id} backend=${backendKey} memberBackend=${memberBackend}`
        );
        console.log(messagesWithJson);

        try {
          if (useStreaming) {
            if (!provider.callStream) {
              emit({
                type: "error",
                message: `Provider ${backendKey} does not support streaming`,
              });
              continue;
            }

            let buffer = "";
            let previousSentBuffer = "";

            for await (const chunk of provider.callStream({
              model: memberModel,
              messages: messagesWithJson,
              scenario,
              ollamaEndpoint:
                typeof ollamaEndpoint === "string" ? ollamaEndpoint : undefined,
              allowedNextSpeakers,
            })) {
              let text: string;
              if (typeof chunk === "string") text = chunk;
              else if (chunk && typeof chunk === "object" && "text" in chunk) {
                text = chunk.text;
              } else text = "";

              text = text.replace(/```json(l)*\s*/, "").replace(/```/g, "");
              buffer += text;

              const utteranceMatch = buffer.match(/"utterance"\s*:\s*"([^"]*)/);
              const nextSpeakerMatch = buffer.match(/"utterance"\s*:\s*"([^"]*)"/);

              text = text.replace(/{\n*\s*"utterance"\s*:\s*"/g, "");
              text = text.replace(/[":{}]/g, "");

              let tailingText = "";
              if (nextSpeakerMatch && memberBackend === "gemini") {
                tailingText = text.replace(
                  /,[\s\S]*next_speakers?[\s\S]*.*/g,
                  ""
                );
              }

              if (utteranceMatch && !nextSpeakerMatch) {
                const currentRaw = utteranceMatch[1];
                const currentUtterance = unescapePartialString(currentRaw);
                const prev = previousSentBuffer || "";
                const deltaText = currentUtterance.startsWith(prev)
                  ? currentUtterance.slice(prev.length)
                  : currentUtterance;

                if (deltaText) {
                  previousSentBuffer = currentUtterance;
                  emit({
                    type: "utterance",
                    agentId: id,
                    name: npc.name,
                    delta: deltaText,
                  });
                }
              }

              if (tailingText !== "") {
                emit({
                  type: "utterance",
                  agentId: id,
                  name: npc.name,
                  delta: tailingText,
                });
              }

              let extracted = extractFirstJsonObject(buffer);
              while (extracted) {
                try {
                  const parsed = JSON.parse(extracted.jsonStr);
                  const duration = parseDurationValue(parsed.duration);
                  const goalScore = parseGoalScoreValue(
                    parsed.goal_achievement_score_pct
                  );
                  const currentTurn = emittedTurnCount + 1;
                  const resolvedNextSpeakers = finalizeNextSpeakersByGoal(
                    normalizeNextSpeakers(
                      parsed.next_speakers ?? parsed.next_speaker
                    ),
                    goalScore,
                    currentTurn,
                    minTurnsBeforeTerminal
                  );
                  let durationSeconds = duration ?? undefined;
                  let estimated = false;
                  if (durationSeconds == null) {
                    const utter = String(parsed.utterance ?? "").replace(/\s+/g, "");
                    durationSeconds = Math.max(1, Math.round(utter.length / 6));
                    estimated = true;
                  }

                  const durationMs = Math.round(durationSeconds * 1000);
                  const startMs = timelineBaseMs + cumulativeMs;
                  const endMs = startMs + durationMs;
                  const startOffsetS =
                    Math.round((cumulativeMs / 1000) * 100) / 100;

                  emit({
                    type: "structured",
                    agentId: id,
                    name: npc.name,
                    utterance: parsed.utterance ?? "",
                    next_speakers: resolvedNextSpeakers,
                    next_speaker: resolvedNextSpeakers[0],
                    duration: durationSeconds,
                    goal_achievement_score_pct: goalScore,
                    start_ms: startMs,
                    end_ms: endMs,
                    start_offset_s: startOffsetS,
                    estimated_duration: estimated,
                  });

                  cumulativeMs += durationMs + INTER_TURN_GAP_MS;
                  emittedTurnCount += 1;
                } catch (e) {
                  console.error("JSON parse error:", e, extracted.jsonStr);
                }

                buffer = buffer.slice(extracted.endIndex);
                extracted = extractFirstJsonObject(buffer);
              }

            }
          } else {
            if (!provider.callSync) {
              emit({
                type: "error",
                message: `Provider ${backendKey} does not support non-streaming`,
              });
              continue;
            }

            const raw = await provider.callSync({
              model: memberModel,
              messages: messagesWithJson,
              scenario,
              ollamaEndpoint:
                typeof ollamaEndpoint === "string" ? ollamaEndpoint : undefined,
              allowedNextSpeakers,
            });
            const parsed = parseStructuredFromText(raw);
            if (!parsed) {
              emit({
                type: "error",
                message: `Failed to parse non-streaming response for ${id}`,
              });
              continue;
            }

            const duration = parseDurationValue(parsed.duration);
            const goalScore = parseGoalScoreValue(
              parsed.goal_achievement_score_pct
            );
            const currentTurn = emittedTurnCount + 1;
            const resolvedNextSpeakers = finalizeNextSpeakersByGoal(
              normalizeNextSpeakers(parsed.next_speakers ?? parsed.next_speaker),
              goalScore,
              currentTurn,
              minTurnsBeforeTerminal
            );
            let durationSeconds = duration ?? undefined;
            let estimated = false;
            if (durationSeconds == null) {
              const utter = String(parsed.utterance ?? "").replace(/\s+/g, "");
              durationSeconds = Math.max(1, Math.round(utter.length / 6));
              estimated = true;
            }
            const durationMs = Math.round(durationSeconds * 1000);
            const startMs = timelineBaseMs + cumulativeMs;
            const endMs = startMs + durationMs;
            const startOffsetS = Math.round((cumulativeMs / 1000) * 100) / 100;

            emit({
              type: "structured",
              agentId: id,
              name: npc.name,
              utterance: parsed.utterance ?? "",
              next_speakers: resolvedNextSpeakers,
              next_speaker: resolvedNextSpeakers[0],
              duration: durationSeconds,
              goal_achievement_score_pct: goalScore,
              start_ms: startMs,
              end_ms: endMs,
              start_offset_s: startOffsetS,
              estimated_duration: estimated,
            });
            cumulativeMs += durationMs + INTER_TURN_GAP_MS;
            emittedTurnCount += 1;
          }
        } catch (err: any) {
          console.error(`stream error for npc=${id}`, err);
          emit({ type: "error", message: err.message || String(err) });
        }
      }
    }
    emit({ type: "done" });
    if (useStreaming) {
      res.end();
    } else {
      res.status(200).json({ events: bufferedEvents });
    }
  } catch (err: any) {
    emit({
      type: "error",
      message: err.message || String(err),
    });
    if (useStreaming) {
      res.end();
    } else {
      res.status(500).json({ events: bufferedEvents });
    }
  }
}
