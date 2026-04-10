import { useState, useRef, useEffect, KeyboardEvent } from "react";
import type { Member, Message } from "../types";
import type { Backend } from "../types";

type ChatPanelProps = {
  scenario?: any;
  messages: Message[];
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  backend: Backend;
  ollamaModel: string;
  ollamaServerAddress: string;
  streamingEnabled: boolean;
  autoRunStartToken: number;
  autoRunStopToken: number;
  autoRunResetToken: number;
  onAutoRunFinished?: (reason: string) => void;
  onTimelineEventsTriggered?: (keys: string[]) => void;
  members?: Member[];
  // 必要なら他のpropsを追加
};

async function startMultiAgentStream(
  payload: any,
  onDelta: (obj: any) => void,
  onDone?: () => void,
  onError?: (error: any) => void
) {
  const res = await fetch("/api/multi-agent", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.body) throw new Error("No response body");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const parts = buf.split("\n\n");
    buf = parts.pop() || "";
    for (const part of parts) {
      const line = part.trim();
      if (!line) continue;
      const m = line.match(/^data: (.*)$/s);
      if (!m) continue;
      try {
        const payload = JSON.parse(m[1]);
        if (payload.type === "done") {
          onDone?.();
        } else {
          // console.log("[SSE] received payload:", payload);
          onDelta(payload);
        }
      } catch (e) {
        console.error("invalid SSE data", e);
      }
    }
  }
  onDone?.();
}

async function startMultiAgentNoStream(
  payload: any,
  onDelta: (obj: any) => void,
  onDone?: () => void
) {
  const res = await fetch("/api/multi-agent", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(errText || `HTTP ${res.status}`);
  }

  const data = await res.json();
  const events = Array.isArray(data?.events) ? data.events : [];
  for (const evt of events) onDelta(evt);
  onDone?.();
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

type TimelineEventItem = {
  time?: string;
  event?: string;
  next?: string | string[];
  action?: TimelineActionItem | TimelineActionItem[];
  directive_id?: string;
};

type TimelineActionItem = {
  type?: string;
  actor?: string;
  to?: string;
  content?: string;
  instruction?: string;
  eventText?: string;
  directiveId?: string;
};

const INTER_TURN_GAP_MS = 5000;
const DEFAULT_AUTO_RUN_MAX_TURNS = 30;

function resolveTimelineEvents(
  scenario: any
): Array<{
  atMs: number;
  text: string;
  markerKey: string;
  nextNpcIds: string[];
  actions: TimelineActionItem[];
}> {
  const originMs = resolveTimelineOriginMs(scenario);
  if (typeof originMs !== "number") return [];

  const items = Array.isArray(scenario?.timeline?.events)
    ? (scenario.timeline.events as TimelineEventItem[])
    : [];

  const resolved = items
    .map((t, idx) => {
      const atMs = resolveEventAtMs(originMs, t.time);
      const text = String(t.event ?? "").trim();
      const markerKey = `${idx}:${String(t.time ?? "")}:${String(t.event ?? "")}`;
      const directiveId =
        typeof t.directive_id === "string" && t.directive_id.trim()
          ? t.directive_id.trim()
          : `timeline-${idx + 1}`;
      const nextNpcIds = Array.isArray(t.next)
        ? t.next.map((v) => String(v).trim()).filter(Boolean)
        : typeof t.next === "string" && t.next.trim()
        ? [t.next.trim()]
        : [];

      const rawActions = Array.isArray(t.action)
        ? t.action
        : t.action && typeof t.action === "object"
        ? [t.action]
        : [];
      const actions = rawActions
        .map((a) => {
          const actor =
            typeof a.actor === "string" && a.actor.trim()
              ? a.actor.trim()
              : nextNpcIds.length === 1
              ? nextNpcIds[0]
              : undefined;
          return {
            type:
              typeof a.type === "string" && a.type.trim()
                ? a.type.trim()
                : "instruction",
            actor,
            to: typeof a.to === "string" && a.to.trim() ? a.to.trim() : undefined,
            content:
              typeof a.content === "string" && a.content.trim()
                ? a.content.trim()
                : undefined,
            instruction:
              typeof a.instruction === "string" && a.instruction.trim()
                ? a.instruction.trim()
                : undefined,
            directiveId,
          } satisfies TimelineActionItem;
        })
        .filter((a) => typeof a.actor === "string" && a.actor.length > 0);

      return { idx, atMs, text, markerKey, nextNpcIds, actions };
    })
    .filter((t) => typeof t.atMs === "number" && t.text.length > 0)
    .sort((a, b) => (a.atMs as number) - (b.atMs as number))
    .map((t) => ({
      atMs: t.atMs as number,
      text: t.text,
      markerKey: t.markerKey,
      nextNpcIds: t.nextNpcIds,
      actions: t.actions,
    }));

  return resolved;
}

function resolveAutoRunMaxTurns(scenario: any): number {
  const raw = scenario?.auto_run?.max_turns;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(1, Math.min(500, Math.floor(raw)));
  }
  return DEFAULT_AUTO_RUN_MAX_TURNS;
}

function resolveMinTurnsBeforeTerminal(scenario: any): number {
  const raw = scenario?.auto_run?.min_turns_before_terminal;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(1, Math.min(100, Math.floor(raw)));
  }
  return 3;
}

function resolveEventAtMs(originMs: number, rawTime?: string): number | undefined {
  if (!rawTime) return undefined;
  const s = String(rawTime).trim();
  if (!s) return undefined;

  // ISO datetime or parseable absolute timestamp.
  const abs = Date.parse(s);
  if (!isNaN(abs)) return abs;

  // Clock-time format like "11:17:00 AM" or "11:17 AM".
  const m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)$/i);
  if (!m) return undefined;
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = m[3] ? Number(m[3]) : 0;
  const ampm = m[4].toUpperCase();
  if (hour === 12) hour = 0;
  if (ampm === "PM") hour += 12;

  const d = new Date(originMs);
  d.setHours(hour, minute, second, 0);
  return d.getTime();
}

export default function ChatPanel({
  scenario,
  messages,
  setMessages,
  backend,
  ollamaModel,
  ollamaServerAddress,
  streamingEnabled,
  autoRunStartToken,
  autoRunStopToken,
  autoRunResetToken,
  onAutoRunFinished,
  onTimelineEventsTriggered,
  members,
}: ChatPanelProps) {
  const initialMessages: Message[] =
    scenario &&
    Array.isArray(scenario.initialMessages) &&
    scenario.initialMessages.length > 0
      ? scenario.initialMessages
      : [
          {
            who: "system",
            text: "シナリオの開始条件を入力してください",
          },
        ];
  const NPCS = scenario?.members ?? [];

  const containerRef = useRef<HTMLDivElement | null>(null);
  const [text, setText] = useState("");
  const [isComposing, setIsComposing] = useState(false);
  const isComposingRef = useRef(false);
  const justComposedRef = useRef(false);
  const [isLoading, setIsLoading] = useState(false);
  const [highlightNpcId, setHighlightNpcId] = useState<string | null>(null);
  const [isInputFocused, setIsInputFocused] = useState(false);
  const autoRunMaxTurns = resolveAutoRunMaxTurns(scenario);
  const minTurnsBeforeTerminal = resolveMinTurnsBeforeTerminal(scenario);

  const runMultiAgentRef = useRef<typeof runMultiAgent | null>(null);
  const messagesRef = useRef<Message[]>(messages);
  const isLoadingRef = useRef(false);
  const runLockRef = useRef(false);
  const handledAutoRunStartTokenRef = useRef(0);
  const autoRunActiveRef = useRef(false);
  const autoTurnCountRef = useRef(0);
  const autoRunIdRef = useRef<string>("");
  const autoRunRecordsRef = useRef<
    Array<{
      runId: string;
      backend: Backend;
      scenarioId?: string;
      turn: number;
      score: number;
      speaker: string;
      at: number;
    }>
  >([]);
  const lastEndAtRef = useRef<number | null>(null); // クライアント側での累積終了時刻（ms）
  const timelineEventsRef = useRef<
    Array<{
      atMs: number;
      text: string;
      markerKey: string;
      nextNpcIds: string[];
      actions: TimelineActionItem[];
    }>
  >([]);
  const nextTimelineEventIndexRef = useRef(0);
  const postedTimelineMarkerKeysRef = useRef<Set<string>>(new Set());

  function reinitializeTimelineState(currentScenario: any) {
    postedTimelineMarkerKeysRef.current = new Set();
    const allEvents = resolveTimelineEvents(currentScenario);
    const originMs = resolveTimelineOriginMs(currentScenario);
    const startupEvents =
      typeof originMs === "number"
        ? allEvents.filter((e) => e.atMs < originMs)
        : [];
    const runtimeEvents =
      typeof originMs === "number"
        ? allEvents.filter((e) => e.atMs >= originMs)
        : allEvents;

    timelineEventsRef.current = runtimeEvents;
    nextTimelineEventIndexRef.current = 0;
    return { startupEvents };
  }

  useEffect(() => {
    runMultiAgentRef.current = runMultiAgent;
  }, [runMultiAgent]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    isLoadingRef.current = isLoading;
  }, [isLoading]);

  function startAutoRunSession() {
    autoTurnCountRef.current = 0;
    autoRunRecordsRef.current = [];
    autoRunIdRef.current = `${scenario?.id ?? "unknown"}-${backend}-${Date.now()}`;
    autoRunActiveRef.current = true;
  }

  function scheduleNpcRun(
    npcId: string,
    opts?: {
      timelineActions?: TimelineActionItem[];
      additionalContext?: Array<{
        role: "user" | "system" | "assistant";
        who?: string;
        content: string;
      }>;
      source?: "manual" | "timeline" | "auto_run";
    },
    waitMs: number = 0,
    retries: number = 12
  ) {
    const attempt = () => {
      if (opts?.source === "auto_run" && !autoRunActiveRef.current) return;
      if (runLockRef.current || isLoadingRef.current) {
        if (retries > 0) {
          setTimeout(() => scheduleNpcRun(npcId, opts, 120, retries - 1), 120);
        }
        return;
      }
      runMultiAgentRef.current?.([npcId], 1, opts);
    };
    setTimeout(attempt, waitMs);
  }

  function flushAutoRunSession(reason: string) {
    if (!autoRunActiveRef.current) return;
    autoRunActiveRef.current = false;
    onAutoRunFinished?.(reason);
    const payload = {
      runId: autoRunIdRef.current,
      scenarioId: scenario?.id,
      backend,
      reason,
      maxTurns: autoRunMaxTurns,
      records: autoRunRecordsRef.current,
      createdAt: new Date().toISOString(),
    };
    try {
      if (typeof window !== "undefined") {
        const key = "auto_run_goal_score_logs";
        const prevRaw = window.localStorage.getItem(key);
        const prev = prevRaw ? JSON.parse(prevRaw) : [];
        const merged = Array.isArray(prev) ? [...prev, payload] : [payload];
        window.localStorage.setItem(key, JSON.stringify(merged));
      }
    } catch {}
    setMessages((prev) => [
      ...prev,
      {
        who: "system",
        text: `自動実行終了: ${reason} (記録件数: ${autoRunRecordsRef.current.length})`,
      },
    ]);
  }

  useEffect(() => {
    if (!autoRunStartToken) return;
    if (handledAutoRunStartTokenRef.current === autoRunStartToken) return;
    handledAutoRunStartTokenRef.current = autoRunStartToken;
    const latestGoal = [...messagesRef.current]
      .reverse()
      .map((m) => m.goalScore)
      .find((v) => typeof v === "number");

    if (typeof latestGoal === "number" && (latestGoal <= 0 || latestGoal >= 100)) {
      setMessages((prev) => [
        ...prev,
        { who: "system", text: "自動実行を開始できません: 既に終端スコアです。" },
      ]);
      onAutoRunFinished?.("terminal_goal");
      return;
    }

    const isResetStart =
      Boolean(autoRunResetToken) && autoRunResetToken === autoRunStartToken;
    if (isResetStart) {
      // 再実行時は会話タイムライン基準を巻き戻す
      lastEndAtRef.current = null;
      setHighlightNpcId(null);
      const { startupEvents } = reinitializeTimelineState(scenario);
      if (startupEvents.length > 0) {
        // 再試行時は初期導入→第一発話を再構築
        appendTimelineSystemEvents(startupEvents, { triggerSpeech: true });
      }
    }

    startAutoRunSession();
    const timer = setTimeout(() => {
      // 開始ボタンで会話を初期化している前提で、先頭話者から自動実行を開始する。
      if (isLoadingRef.current || runLockRef.current) return;
      const hasPendingNpc = messagesRef.current.some(
        (m) => typeof m.who === "string" && m.who.startsWith("npc:") && m.text === ""
      );
      if (hasPendingNpc) return;
      if (isResetStart) return;
      const fromTimeline = Array.isArray(scenario?.timeline?.events)
        ? scenario.timeline.events
            .map((e: any) =>
              Array.isArray(e?.next)
                ? e.next.map((v: any) => String(v).trim()).find(Boolean)
                : typeof e?.next === "string" && e.next.trim()
                ? e.next.trim()
                : ""
            )
            .find(Boolean)
        : "";
      const starterNpcId =
        highlightNpcId || fromTimeline || (scenario?.members?.[0]?.id ?? "");
      if (starterNpcId) scheduleNpcRun(starterNpcId, { source: "auto_run" });
    }, 150);
    return () => clearTimeout(timer);
  }, [autoRunStartToken, autoRunResetToken, scenario, backend]);

  useEffect(() => {
    if (!autoRunStopToken) return;
    if (autoRunActiveRef.current) {
      flushAutoRunSession("manual_stop");
    }
  }, [autoRunStopToken]);

  // Reset client-side accumulated timeline when scenario changes
  useEffect(() => {
    console.log('[scenario] changed, resetting lastEndAtRef');
    lastEndAtRef.current = null;
    const { startupEvents } = reinitializeTimelineState(scenario);

    if (startupEvents.length > 0) {
      // シナリオ選択時は、初期導入に続く第一発話を1回だけ自動で開始する
      appendTimelineSystemEvents(startupEvents, { triggerSpeech: true });
    }
  }, [scenario?.id]);

  useEffect(() => {
    function globalKeyDown(e: KeyboardEvent) {
      if (isInputFocused) return;
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        if (highlightNpcId) {
          // runMultiAgent([highlightNpcId], 1);
          runMultiAgentRef.current?.([highlightNpcId], 1);

          setHighlightNpcId(null);
        }
      }
    }
    window.addEventListener("keydown", globalKeyDown as any);
    return () => window.removeEventListener("keydown", globalKeyDown as any);
  }, [isInputFocused, highlightNpcId]);

  const sendMessage = async () => {
    if (!text.trim()) return;
    const userMsg: Message = { who: "master", text };
    setMessages((prev) => [...prev, userMsg]);
    setText("");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      const nativeComposing =
        (e as any).nativeEvent && (e as any).nativeEvent.isComposing;
      if (
        isComposingRef.current ||
        isComposing ||
        nativeComposing ||
        justComposedRef.current
      )
        return;
      e.preventDefault();
      sendMessage();
    }
  };
  const onCompositionStart = () => {
    isComposingRef.current = true;
    setIsComposing(true);
  };
  const onCompositionEnd = () => {
    isComposingRef.current = false;
    setIsComposing(false);
    justComposedRef.current = true;
    setTimeout(() => {
      justComposedRef.current = false;
    }, 0);
  };

  async function runMultiAgent(
    selectedNpcIds: string[],
    rounds = 1,
    opts?: {
      timelineActions?: TimelineActionItem[];
      additionalContext?: Array<{
        role: "user" | "system" | "assistant";
        who?: string;
        content: string;
      }>;
      source?: "manual" | "timeline" | "auto_run";
    }
  ) {
    if (opts?.source === "auto_run" && !autoRunActiveRef.current) return;
    if (runLockRef.current || isLoadingRef.current) return;
    runLockRef.current = true;
    setMessages((prev) => {
      const toAdd = selectedNpcIds
        .map((id) => {
          const who = `npc:${id}`;
          return {
            who,
            text: "",
            backend, // props から来る値
            model:
              backend === "ollama"
                ? ollamaModel
                : backend === "gemini"
                ? "gemini-3-flash-preview"
                : undefined,
          } as Message;
        })
      return [...prev, ...toAdd];
    });

    const baseMessages = messagesRef.current;
    const messagesArray = baseMessages.map((m) => {
      if (m.who === "system") {
        return {
          role: "system",
          content: `【管理者発言】${m.text}`,
          who: "master",
          startAt: m.startAt,
          endAt: m.endAt,
          duration: m.duration,
        };
      } else if (m.who === "master" || m.who === "user") {
        return {
          role: "user",
          content: m.text,
          who: m.who,
          startAt: m.startAt,
          endAt: m.endAt,
          duration: m.duration,
        };
      } else if (typeof m.who === "string" && m.who.startsWith("npc:")) {
        return {
          role: "assistant",
          content: m.text,
          who: m.who,
          startAt: m.startAt,
          endAt: m.endAt,
          duration: m.duration,
        };
      } else {
        return {
          role: "system",
          content: m.text,
          who: m.who,
          startAt: m.startAt,
          endAt: m.endAt,
          duration: m.duration,
        };
      }
    });
    const contextWithAdditional = [
      ...messagesArray,
      ...(opts?.additionalContext ?? []),
    ];

    setIsLoading(true);
    try {
      const payload = {
        npcIds: selectedNpcIds,
        rounds,
        context: contextWithAdditional,
        backend,
        ollamaEndpoint: backend === "ollama" ? ollamaServerAddress : undefined,
        streamingEnabled,
        model:
          backend === "ollama"
            ? ollamaModel
            : backend === "gemini"
            ? "gemini-3-flash-preview"
            : undefined,
        structured: true,
        scenario,
        timelineActions: opts?.timelineActions ?? [],
      };

      const handleEvent = (evt: any) => {
        if (evt.type === "error" || evt.error) {
          const message = evt?.message || evt?.error || "不明なエラー";
          setMessages((prev) => [
            ...prev,
            { who: "system", text: `エラー: ${message}` },
          ]);
          setIsLoading(false);
          return;
        }
        if (evt.done || evt.type === "done") {
          setIsLoading(false);
          return;
        }

        if (evt.type === "timeline_start" && typeof evt.start_ms === "number") {
          let scenarioBaseMs: number | undefined = undefined;
          try {
            scenarioBaseMs = resolveTimelineOriginMs(scenario);
          } catch {}

          const startMs: number = scenarioBaseMs ?? evt.start_ms;
          if (lastEndAtRef.current == null) {
            lastEndAtRef.current = startMs;
            setMessages((prev) =>
              prev.map((m) =>
                typeof m.who === "string" &&
                m.who.startsWith("npc:") &&
                m.text === "" &&
                !m.startAt
                  ? { ...m, startAt: startMs }
                  : m
              )
            );
          }
          // fire events that are already due at the start point
          postDueTimelineEvents(startMs);
          return;
        }

        let delta: string | undefined = undefined;
        let who: string = "";
        if (evt.delta && evt.agentId) {
          delta = evt.delta;
          who = `npc:${evt.agentId}`;
        } else if (
          evt.message &&
          typeof evt.message.content === "string" &&
          evt.message.role === "assistant"
        ) {
          delta = evt.message.content;
          who = "assistant";
        } else if (evt.type === "structured" && evt.utterance != null) {
          const finalUtterance = evt.utterance;
          const nextCandidates = Array.isArray(evt.next_speakers)
            ? evt.next_speakers.map((v: any) => String(v || "").trim()).filter(Boolean)
            : typeof evt.next_speaker === "string" && evt.next_speaker.trim()
            ? [evt.next_speaker.trim()]
            : [];
          const primaryNext = nextCandidates[0];
          let durationSeconds: number | undefined =
            typeof evt.duration === "number" ? evt.duration : undefined;
          const goalScore =
            typeof evt.goal_achievement_score_pct === "number"
              ? evt.goal_achievement_score_pct
              : undefined;
          if (durationSeconds == null) {
            const plain = String(finalUtterance ?? "").replace(/\s+/g, "");
            durationSeconds = Math.max(1, Math.round(plain.length / 6));
          }
          const durationMs = Math.round(durationSeconds * 1000);
          const computedStartAt =
            lastEndAtRef.current ??
            (typeof evt.start_ms === "number" ? evt.start_ms : Date.now());
          const computedEndAt = computedStartAt + durationMs;

          if (primaryNext === "player") {
            who = "system";
            setHighlightNpcId(null);
          } else if (primaryNext) {
            who = `npc:${evt.agentId}`;
            setHighlightNpcId(primaryNext);
          } else {
            // next_speaker が欠落していても発話自体は表示し、無音失敗を避ける
            who = `npc:${evt.agentId}`;
            setHighlightNpcId(null);
          }

          if (who) {
            setMessages((prev) => {
              const idx = prev
                .map((m) => m.who)
                .lastIndexOf(who as Message["who"]);
              if (idx >= 0 && idx === prev.length - 1) {
                const copy = [...prev];
                copy[idx] = {
                  ...copy[idx],
                  text: finalUtterance,
                  duration: durationSeconds ?? copy[idx].duration,
                  goalScore: goalScore ?? copy[idx].goalScore,
                  startAt: computedStartAt,
                  endAt: computedEndAt,
                };
                return copy;
              }
              return [
                ...prev,
                {
                  who: who as Message["who"],
                  text: finalUtterance,
                  duration: durationSeconds,
                  goalScore,
                  startAt: computedStartAt,
                  endAt: computedEndAt,
                },
              ];
            });
            lastEndAtRef.current = computedEndAt + INTER_TURN_GAP_MS;
            const timelineTriggeredSpeech = postDueTimelineEvents(
              computedEndAt + INTER_TURN_GAP_MS
            );

            if (autoRunActiveRef.current) {
              autoTurnCountRef.current += 1;
              if (typeof goalScore === "number") {
                autoRunRecordsRef.current.push({
                  runId: autoRunIdRef.current,
                  backend,
                  scenarioId: scenario?.id,
                  turn: autoTurnCountRef.current,
                  score: goalScore,
                  speaker: String(evt?.agentId ?? ""),
                  at: computedEndAt,
                });
              }

              const isTerminalGoal =
                typeof goalScore === "number" &&
                (goalScore <= 0 || goalScore >= 100) &&
                autoTurnCountRef.current >= minTurnsBeforeTerminal;
              const isTurnLimit = autoTurnCountRef.current >= autoRunMaxTurns;
              const hasNextNpc = Boolean(primaryNext && primaryNext !== "player");

              if (isTerminalGoal) {
                flushAutoRunSession(`terminal_goal(${Math.round(goalScore ?? 0)}%)`);
              } else if (isTurnLimit) {
                flushAutoRunSession("max_turns_reached");
              } else if (timelineTriggeredSpeech) {
                // system介入で実際に next 話者が起動された場合のみ、その切替を優先する
              } else if (!hasNextNpc) {
                flushAutoRunSession("no_next_speaker");
              } else {
                scheduleNpcRun(primaryNext, { source: "auto_run" }, 300);
              }
            }
          }
          return;
        }

        if (delta !== undefined && who) {
          setMessages((prev) => {
            const idx = prev.map((m) => m.who).lastIndexOf(who as Message["who"]);
            if (idx >= 0 && idx === prev.length - 1) {
              const copy = [...prev];
              copy[idx] = {
                ...copy[idx],
                text: copy[idx].text + delta,
              };
              return copy;
            }
            return [...prev, { who: who as Message["who"], text: delta }];
          });
        }
      };

      if (streamingEnabled) {
        await startMultiAgentStream(
          payload,
          handleEvent,
          () => {
            setIsLoading(false);
          },
          (_err) => {
            setMessages((prev) => [
              ...prev,
              { who: "system", text: "通信でエラーが発生しました。" },
            ]);
            setIsLoading(false);
          }
        );
      } else {
        await startMultiAgentNoStream(payload, handleEvent, () => {
          setIsLoading(false);
        });
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { who: "system", text: "通信でエラーが発生しました。" },
      ]);
      setIsLoading(false);
    } finally {
      runLockRef.current = false;
    }
  }

  function postDueTimelineEvents(untilMs: number): boolean {
    const all = timelineEventsRef.current;
    let idx = nextTimelineEventIndexRef.current;
    const due: Array<{
      atMs: number;
      text: string;
      markerKey: string;
      nextNpcIds: string[];
      actions: TimelineActionItem[];
    }> = [];

    while (idx < all.length && all[idx].atMs <= untilMs) {
      if (!postedTimelineMarkerKeysRef.current.has(all[idx].markerKey)) {
        due.push(all[idx]);
      }
      idx += 1;
    }
    if (due.length === 0) return false;

    nextTimelineEventIndexRef.current = idx;
    return appendTimelineSystemEvents(due, { triggerSpeech: true });
  }

  function appendTimelineSystemEvents(
    events: Array<{
      atMs: number;
      text: string;
      markerKey: string;
      nextNpcIds: string[];
      actions: TimelineActionItem[];
    }>,
    opts?: { triggerSpeech?: boolean }
  ): boolean {
    if (events.length === 0) return false;
    for (const e of events) postedTimelineMarkerKeysRef.current.add(e.markerKey);
    onTimelineEventsTriggered?.(events.map((d) => d.markerKey));
    setMessages((prev) => [
      ...prev,
      ...events.map((d) => ({
        who: "master" as const,
        text: `${new Date(d.atMs).toLocaleTimeString()} ${d.text}`,
      })),
    ]);

    let triggeredAnySpeech = false;
    if (opts?.triggerSpeech) {
      const uniqueNpcIds: string[] = [];
      const actionMap: Record<string, TimelineActionItem[]> = {};
      for (const e of events) {
        for (const id of e.nextNpcIds) {
          if (!uniqueNpcIds.includes(id)) uniqueNpcIds.push(id);
        }
        for (const action of e.actions) {
          if (!action.actor) continue;
          if (!actionMap[action.actor]) actionMap[action.actor] = [];
          actionMap[action.actor].push({
            ...action,
            eventText: e.text,
          });
        }
      }
      for (const id of uniqueNpcIds) {
        triggeredAnySpeech = true;
        scheduleNpcRun(id, {
          timelineActions: actionMap[id] ?? [],
          additionalContext: events.map((d) => ({
            role: "user" as const,
            who: "master",
            content: `${new Date(d.atMs).toLocaleTimeString()} ${d.text}`,
          })),
          source: autoRunActiveRef.current ? "auto_run" : "timeline",
        });
      }
    }
    return triggeredAnySpeech;
  }

  useEffect(() => {
    const el = containerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  return (
    <div className="flex flex-col h-full max-h-full">
      <div
        ref={containerRef}
        className="chatpanel flex-1 bg-black mb-4 overflow-y-auto max-h-[60vh] p-2 border rounded"
      >
        {messages.map((m, i) => (
          <div
            key={i}
            className={`message-container flex ${
              m.who === "master" || m.who === "user"
                ? "justify-end"
                : "justify-start"
            } mb-2 items-end`}
          >
            {typeof m.who === "string" &&
              m.who.startsWith("npc:") &&
              (() => {
                const memberId = m.who.replace(/^npc:/, "");
                const member = members?.find(
                  (mem) => mem.id === memberId
                );
                const backend = member?.backend ?? m.backend ?? "";
                const model = member?.model ?? m.model ?? "";
                return (
                  <div
                    className="avatar"
                    data-backend={backend ?? ""}
                    data-model={model ?? ""}
                  >
                    <img
                      src={`/scenarios/${scenario.id}/avatars/${
                        NPCS.find((n: Member) => `npc:${n.id}` === m.who)
                          ?.avatar
                      }`}
                      alt="avatar"
                      className="w-24 h-24 rounded-md mr-2"
                    />
                  </div>
                );
              })()}
            <div
              className={`message-baloon ${
                m.who === "master" || m.who === "user"
                  ? "bg-blue-600 text-white"
                  : "bg-gray-100 text-gray-900"
              } px-4 py-2 rounded-lg max-w-[80%]`}
            >
              {m.text === "" ? (
                <span className="text-gray-400 animate-pulse">...</span>
              ) : (
                <>
                  <div>{m.text}</div>
                  {(typeof m.duration === 'number' ||
                    typeof m.endAt === 'number' ||
                    typeof m.goalScore === 'number') && (
                    <div className="text-xs text-gray-500 mt-1">
                      (
                      {typeof m.duration === 'number' && (
                        <>発話時間: {m.duration}s</>
                      )}
                      {typeof m.endAt === 'number' && (
                        <>
                          {typeof m.duration === 'number' ? ", " : ""}
                          終了: {new Date(m.endAt).toLocaleTimeString()}
                        </>
                      )}
                      {typeof m.goalScore === 'number' && (
                        <>
                          {typeof m.duration === 'number' ||
                          typeof m.endAt === 'number'
                            ? ", "
                            : ""}
                          任務到達度: {Math.round(m.goalScore)}%
                        </>
                      )}
                      )
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        ))}
        {isLoading && <div className="text-sm text-gray-500">思案中...</div>}
      </div>

      <div className="flex gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          onFocus={() => setIsInputFocused(true)}
          onBlur={() => setIsInputFocused(false)}
          onCompositionStart={onCompositionStart}
          onCompositionEnd={onCompositionEnd}
          className="flex-1 border rounded px-3 py-2"
          placeholder="メッセージを入力..."
        />
        <button
          onClick={sendMessage}
          className="bg-blue-600 text-white px-4 py-2 rounded"
        >
          送信
        </button>
      </div>

      <div className="mt-3 flex gap-2 flex-wrap items-center">
        {NPCS.map((n: Member) => (
          <button
            key={n.id}
            onClick={() => {
              runMultiAgent([n.id], 1);
              setHighlightNpcId(null);
            }}
            className={
              `px-2 py-1 border rounded flex items-center gap-2` +
              (highlightNpcId === n.id
                ? " next-speaker"
                : "")
            }
          >
            <img
              src={`/scenarios/${scenario.id}/avatars/${n.avatar}`}
              className="w-6 h-6 rounded-full"
            />
            <span>{n.name}に喋らせる</span>
          </button>
        ))}
      </div>
    </div>
  );
}
