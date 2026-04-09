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

export default function ChatPanel({
  scenario,
  messages,
  setMessages,
  backend,
  ollamaModel,
  ollamaServerAddress,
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

  const runMultiAgentRef = useRef<typeof runMultiAgent | null>(null);
  const lastEndAtRef = useRef<number | null>(null); // クライアント側での累積終了時刻（ms）
  useEffect(() => {
    runMultiAgentRef.current = runMultiAgent;
  }, [runMultiAgent]);

  // Reset client-side accumulated timeline when scenario changes
  useEffect(() => {
    console.log('[scenario] changed, resetting lastEndAtRef');
    lastEndAtRef.current = null;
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
    const userMsg: Message = { who: "user", text };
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

  async function runMultiAgent(selectedNpcIds: string[], rounds = 1) {
    setMessages((prev) => {
      const toAdd = selectedNpcIds
        .map((id) => {
          const who = `npc:${id}`;
          if (prev.length > 0 && prev[prev.length - 1].who === who) return null;
          return {
            who,
            text: "",
            backend, // props から来る値
            model:
              backend === "ollama"
                ? ollamaModel
                : backend === "gemini"
                ? "gemini-2.5-flash"
                : undefined,
          } as Message;
        })
        .filter(Boolean);
      return [...prev, ...(toAdd as Message[])];
    });

    const messagesArray = messages.map((m) => {
      if (m.who === "system") {
        return {
          role: "system",
          content: `【管理者発言】${m.text}`,
          who: "user",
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

    setIsLoading(true);
    try {
      await startMultiAgentStream(
        {
          npcIds: selectedNpcIds,
          rounds,
          context: messagesArray,
          backend,
          ollamaEndpoint: backend === "ollama" ? ollamaServerAddress : undefined,
          model:
            backend === "ollama"
              ? ollamaModel
              : backend === "gemini"
              ? "gemini-2.5-flash"
              : undefined,
          structured: true,
          scenario,
        },
        (evt) => {
          // console.log('[onDelta] evt=', evt, 'lastEndAt=', lastEndAtRef.current);
        if (evt.error) {
            setMessages((prev) => [
              ...prev,
              { who: "system", text: `エラー: ${evt.error}` },
            ]);
            setIsLoading(false);
            return;
          }
          if (evt.done || evt.type === "done") {
            setIsLoading(false);
            return;
          }

          // timeline start event: initialize startAt for newly added empty npc messages
          if (evt.type === "timeline_start" && typeof evt.start_ms === "number") {
            // Prefer scenario.timeline.start if provided in scenario.json
            let scenarioBaseMs: number | undefined = undefined;
            try {
              const s = (scenario as any)?.timeline_start ?? (scenario as any)?.timeline?.start;
              if (s != null) {
                if (typeof s === "number") {
                  scenarioBaseMs = s > 1e12 ? s : s * 1000;
                } else if (typeof s === "string") {
                  const parsed = Date.parse(s);
                  if (!isNaN(parsed)) scenarioBaseMs = parsed;
                }
              }
            } catch (e) {
              // ignore and fallback to evt.start_ms
            }

            const startMs: number = scenarioBaseMs ?? evt.start_ms;
            // set client-side last end time to timeline start, but only if not already set
            if (lastEndAtRef.current == null) {
              console.log('[timeline_start] initializing lastEndAtRef to', startMs);
              lastEndAtRef.current = startMs;

              // set startAt for messages that are empty placeholders (text === "") and npc
              setMessages((prev) =>
                prev.map((m) =>
                  typeof m.who === "string" && m.who.startsWith("npc:") && m.text === "" && !m.startAt
                    ? { ...m, startAt: startMs }
                    : m
                )
              );
            } else {
              console.log('[timeline_start] ignored because lastEndAtRef already set to', lastEndAtRef.current);
            }
            return;
          }
          let delta: string | undefined = undefined;
          let who: string = "";
          if (evt.delta && evt.agentId) {
            delta = evt.delta;
            who = `npc:${evt.agentId}`;
            // console.log('[onDelta] partial delta for', who, 'delta=', delta);
          } else if (
            evt.message &&
            typeof evt.message.content === "string" &&
            evt.message.role === "assistant"
          ) {
            delta = evt.message.content;
            who = "assistant";
            // console.log('[onDelta] assistant message delta=', delta);
          } else if (
            evt.type === "structured" &&
            evt.utterance != null &&
            evt.next_speaker
          ) {
            // For structured events, the utterance may have been streamed already as partials.
            // Replace the current message text with the finalized utterance to avoid duplication,
            // and attach duration metadata if present.
            const finalUtterance = evt.utterance;
            // Determine duration: prefer evt.duration, otherwise estimate
            let durationSeconds: number | undefined = typeof evt.duration === "number" ? evt.duration : undefined;
            let estimated = false;
            if (durationSeconds == null) {
              const plain = String(finalUtterance ?? "").replace(/\s+/g, "");
              durationSeconds = Math.max(1, Math.round(plain.length / 6));
              estimated = true;
            }
            const durationMs = Math.round(durationSeconds * 1000);

            // Compute startAt using client-side cumulative lastEndAtRef if present
            const beforeLastEnd = lastEndAtRef.current;
            const computedStartAt = beforeLastEnd ?? (typeof evt.start_ms === 'number' ? evt.start_ms : Date.now());
            const computedEndAt = computedStartAt + durationMs;

            console.log('[structured] agent=', evt.agentId, 'duration=', durationSeconds, 'estimated=', estimated, 'beforeLastEnd=', beforeLastEnd, 'computedStartAt=', computedStartAt, 'computedEndAt=', computedEndAt);

            if (evt.next_speaker === "player") {
              who = "system";
              setHighlightNpcId(null);
            } else {
              who = `npc:${evt.agentId}`;
              setHighlightNpcId(evt.next_speaker);
            }

            if (who) {
              setMessages((prev) => {
                const idx = prev.map((m) => m.who).lastIndexOf(who as Message["who"]);
                if (idx >= 0 && idx === prev.length - 1) {
                  const copy = [...prev];
                  copy[idx] = {
                    ...copy[idx],
                    // Replace text with finalized utterance (do not append)
                    text: finalUtterance,
                    // Attach duration if provided
                    duration: durationSeconds ?? copy[idx].duration,
                    // Use client-computed timeline info
                    startAt: computedStartAt,
                    endAt: computedEndAt,
                  };
                  return copy;
                }
                // No existing message, add new one with duration and timeline
                return [...prev, { who: who as Message["who"], text: finalUtterance, duration: durationSeconds, startAt: computedStartAt, endAt: computedEndAt }];
              });

              // Update client-side cumulative end time for next utterance
              lastEndAtRef.current = computedEndAt;
              console.log('[structured] updated lastEndAtRef to', lastEndAtRef.current);
            }
          }
          // For non-structured deltas, existing handling below will apply
          else if (delta !== undefined && who) {
            setMessages((prev) => {
              const idx = prev
                .map((m) => m.who)
                .lastIndexOf(who as Message["who"]);
              if (idx >= 0 && idx === prev.length - 1) {
                const copy = [...prev];
                copy[idx] = {
                  ...copy[idx],
                  text: copy[idx].text + delta,
                };
                return copy;
              }
              return [...prev, { who: who as Message["who"], text: delta! }];
            });
          }
        },
        () => {
          setIsLoading(false);
        },
        (err) => {
          setMessages((prev) => [
            ...prev,
            { who: "system", text: "通信でエラーが発生しました。" },
          ]);
          setIsLoading(false);
        }
      );
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { who: "system", text: "通信でエラーが発生しました。" },
      ]);
      setIsLoading(false);
    }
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
              m.who === "user" ? "justify-end" : "justify-start"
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
                m.who === "user"
                  ? "bg-blue-600 text-white"
                  : "bg-gray-100 text-gray-900"
              } px-4 py-2 rounded-lg max-w-[80%]`}
            >
              {m.text === "" ? (
                <span className="text-gray-400 animate-pulse">...</span>
              ) : (
                <>
                  <div>{m.text}</div>
                  {typeof m.duration === 'number' && (
                    <div className="text-xs text-gray-500 mt-1">
                      (発話時間: {m.duration}s
                      {typeof m.endAt === 'number' && (
                        <>
                          , 終了: {new Date(m.endAt).toLocaleTimeString()}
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
