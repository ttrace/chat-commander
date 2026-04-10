import React, { useState, useEffect } from "react";
import MainPanel from "../components/MainPanel";
import ChatPanel from "../components/ChatPanel";
import { Scenario, Member, Message, Backend } from "../types";

// import ModelSelectorPanel from "../components/ModelSelectorPanel"; // ← 未使用のため削除
// import OpenAI from "openai"; // ← 未使用のため削除

export default function Home() {
  // シナリオID・データ・メンバーリスト用state
  const [scenarioId, setScenarioId] = useState("");
  const [scenario, setScenario] = useState<Scenario | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);

  // モデル選択関連 state（index.tsx にて管理）
  const [selectorOpen, setSelectorOpen] = useState(false);
  const [backend, setBackend] = useState<Backend>("openai");
  const [ollamaModel, setOllamaModel] = useState("ollama:latest");
  const [ollamaServerAddress, setOllamaServerAddress] = useState("http://localhost:11434");
  const [streamingEnabled, setStreamingEnabled] = useState(true);
  const [autoRunRunning, setAutoRunRunning] = useState(false);
  const [autoRunStartToken, setAutoRunStartToken] = useState(0);
  const [autoRunStopToken, setAutoRunStopToken] = useState(0);
  const [autoRunResetToken, setAutoRunResetToken] = useState(0);
  const [autoRunNeedsResetOnStart, setAutoRunNeedsResetOnStart] = useState(false);
  const [triggeredTimelineEventKeys, setTriggeredTimelineEventKeys] = useState<string[]>([]);

  //テーマ
  const [theme, setTheme] = useState<string>("default");

  const seedInitialMessages = (json: Scenario): Message[] => {
    const initialGoalScoreRaw = (json as any)?.mission?.objective?.initial_goal_achievement_score_pct;
    const initialGoalScore =
      typeof initialGoalScoreRaw === "number" && Number.isFinite(initialGoalScoreRaw)
        ? Math.max(0, Math.min(100, initialGoalScoreRaw))
        : undefined;
    return (json.initialMessages ?? []).map((m) =>
      typeof initialGoalScore === "number" && typeof m.goalScore !== "number"
        ? { ...m, goalScore: initialGoalScore }
        : m
    );
  };

  // シナリオ変更時のデータ取得
  useEffect(() => {
    if (!scenarioId) return;
    fetch(`/scenarios/${scenarioId}/scenario.json`)
      .then((res) => (res.ok ? res.json() : Promise.reject(res.statusText)))
      .then((json: Scenario) => {
        const seededInitialMessages = seedInitialMessages(json);
        setScenario(json);
        setMembers(json.members ?? []);
        setMessages(seededInitialMessages);
        setTriggeredTimelineEventKeys([]);
      })
      .catch(() => {
        setScenario(null);
        setMembers([]);
      });
  }, [scenarioId]);

  return (
    <div className={`app-container theme-${theme}`}>
      <div className="card">
        <div className="col-span-1 overflow-auto">
          <MainPanel
            theme={theme}
            setTheme={setTheme}
            scenarioId={scenarioId}
            onSelectScenario={setScenarioId}
            scenario={scenario ?? undefined}
            members={members}
            selectorOpen={selectorOpen}
            setSelectorOpen={setSelectorOpen}
            backend={backend}
            setBackend={setBackend}
            ollamaModel={ollamaModel}
            setOllamaModel={setOllamaModel}
            ollamaServerAddress={ollamaServerAddress}
            setOllamaServerAddress={setOllamaServerAddress}
            streamingEnabled={streamingEnabled}
            setStreamingEnabled={setStreamingEnabled}
            autoRunRunning={autoRunRunning}
            onToggleAutoRun={() => {
              if (autoRunRunning) {
                setAutoRunRunning(false);
                setAutoRunStopToken(Date.now());
                return;
              }
              const token = Date.now();
              if (scenario && autoRunNeedsResetOnStart) {
                setMessages(seedInitialMessages(scenario));
                setTriggeredTimelineEventKeys([]);
                setAutoRunResetToken(token);
              } else {
                // 再開時は reset 扱いにしない
                setAutoRunResetToken(0);
              }
              setAutoRunRunning(true);
              setAutoRunStartToken(token);
            }}
            triggeredTimelineEventKeys={triggeredTimelineEventKeys}
          />
        </div>
        <div className="col-span-2 flex flex-col">
          <h1 className="text-2xl font-bold mb-4">対策会議室</h1>
          <ChatPanel
            scenario={scenario}
            messages={messages}
            setMessages={setMessages}
            backend={backend} // 追加: ChatPanelへ渡す
            ollamaModel={ollamaModel} // 追加: ChatPanelへ渡す
            ollamaServerAddress={ollamaServerAddress}
            streamingEnabled={streamingEnabled}
            autoRunStartToken={autoRunStartToken}
            autoRunStopToken={autoRunStopToken}
            autoRunResetToken={autoRunResetToken}
            onAutoRunFinished={(reason) => {
              setAutoRunRunning(false);
              setAutoRunNeedsResetOnStart(reason !== "manual_stop");
            }}
            onTimelineEventsTriggered={(keys) =>
              setTriggeredTimelineEventKeys((prev) => {
                const merged = new Set(prev);
                for (const key of keys) merged.add(key);
                return Array.from(merged);
              })
            }
            members={members} // 追加: ChatPanelへ渡す
          />
        </div>
      </div>
    </div>
  );
}
