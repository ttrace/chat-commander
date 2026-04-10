import React, { useEffect, useRef, useState } from "react";

type RunRecord = {
  turn?: number;
  score?: number;
  speaker?: string;
  at?: number;
};

type RunLog = {
  runId?: string;
  scenarioId?: string;
  backend?: string;
  reason?: string;
  createdAt?: string;
  records?: RunRecord[];
};

const OPENAI_COLORS = ["#1d4ed8", "#2563eb", "#3b82f6", "#60a5fa"];
const GEMINI_COLORS = ["#047857", "#059669", "#10b981", "#34d399"];
const OTHER_COLORS = ["#7c3aed", "#d97706", "#e11d48", "#0891b2"];
const STORAGE_KEY = "auto_run_goal_score_logs";

function toNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  return null;
}

function formatRunDate(run: RunLog): string {
  const created = run.createdAt ? Date.parse(run.createdAt) : NaN;
  if (Number.isFinite(created)) return new Date(created).toLocaleString();
  const m = String(run.runId ?? "").match(/-(\d{10,17})$/);
  if (m) {
    const ms = Number(m[1]);
    if (Number.isFinite(ms)) return new Date(ms).toLocaleString();
  }
  return "-";
}

export default function AutoRunLogsPage() {
  const [runs, setRuns] = useState<RunLog[]>([]);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const loadRuns = () => {
    if (typeof window === "undefined") return;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      setRuns(Array.isArray(parsed) ? (parsed as RunLog[]) : []);
    } catch {
      setRuns([]);
    }
  };

  const saveRuns = (nextRuns: RunLog[]) => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(nextRuns));
    setRuns(nextRuns);
  };

  const clearRuns = () => {
    if (typeof window === "undefined") return;
    if (!window.confirm("保存済みログを削除します。よろしいですか？")) return;
    window.localStorage.removeItem(STORAGE_KEY);
    setRuns([]);
  };

  const downloadCsv = () => {
    if (runs.length === 0) {
      alert("ログがありません。");
      return;
    }
    const header = [
      "run_id",
      "scenario_id",
      "backend",
      "reason",
      "turn",
      "score",
      "speaker",
      "at",
      "created_at",
    ];
    const escapeCsv = (v: unknown) => {
      const s = String(v ?? "");
      if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
      return s;
    };
    const rows: string[] = [header.join(",")];
    for (const run of runs) {
      const records = Array.isArray(run.records) ? run.records : [];
      if (records.length === 0) {
        rows.push(
          [
            run.runId,
            run.scenarioId,
            run.backend,
            run.reason,
            "",
            "",
            "",
            "",
            run.createdAt,
          ]
            .map(escapeCsv)
            .join(",")
        );
        continue;
      }
      for (const rec of records) {
        rows.push(
          [
            run.runId,
            run.scenarioId,
            run.backend,
            run.reason,
            rec.turn,
            rec.score,
            rec.speaker,
            rec.at ? new Date(rec.at).toISOString() : "",
            run.createdAt,
          ]
            .map(escapeCsv)
            .join(",")
        );
      }
    }
    const blob = new Blob([rows.join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `auto_run_goal_scores_${new Date()
      .toISOString()
      .replace(/[:.]/g, "-")}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const parseCsvLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = "";
    let inQuote = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuote) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') {
          inQuote = false;
        } else {
          cur += ch;
        }
      } else if (ch === ",") {
        out.push(cur);
        cur = "";
      } else if (ch === '"') {
        inQuote = true;
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  };

  const onImportCsv: React.ChangeEventHandler<HTMLInputElement> = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length <= 1) {
      alert("CSVにデータ行がありません。");
      return;
    }

    const header = parseCsvLine(lines[0]);
    const idx = (name: string) => header.indexOf(name);
    const requiredCols = ["run_id", "turn", "score"];
    if (requiredCols.some((c) => idx(c) < 0)) {
      alert("CSVヘッダ形式が不正です。");
      return;
    }

    const runMap = new Map<string, RunLog>();
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const runId = cols[idx("run_id")] || `imported-${i}`;
      const scenarioId = idx("scenario_id") >= 0 ? cols[idx("scenario_id")] : "";
      const backend = idx("backend") >= 0 ? cols[idx("backend")] : "";
      const reason = idx("reason") >= 0 ? cols[idx("reason")] : "";
      const createdAt = idx("created_at") >= 0 ? cols[idx("created_at")] : "";
      const turnRaw = cols[idx("turn")];
      const scoreRaw = cols[idx("score")];
      const speaker = idx("speaker") >= 0 ? cols[idx("speaker")] : "";
      const atRaw = idx("at") >= 0 ? cols[idx("at")] : "";

      if (!runMap.has(runId)) {
        runMap.set(runId, {
          runId,
          scenarioId,
          backend,
          reason,
          createdAt,
          records: [],
        });
      }
      const run = runMap.get(runId)!;
      const turn = Number(turnRaw);
      const score = Number(scoreRaw);
      if (Number.isFinite(turn) && Number.isFinite(score)) {
        const atMs = atRaw ? Date.parse(atRaw) : NaN;
        run.records!.push({
          turn,
          score,
          speaker,
          at: Number.isFinite(atMs) ? atMs : undefined,
        });
      }
    }

    const importedRuns = Array.from(runMap.values());
    saveRuns(importedRuns);
    e.target.value = "";
  };

  useEffect(() => {
    loadRuns();
  }, []);

  const pointsByRun = runs
    .map((run, idx) => {
      const points = (run.records ?? [])
        .map((r, ridx) => {
          const turn = toNum(r.turn);
          const score = toNum(r.score);
          if (turn == null || score == null) return null;
          const at =
            typeof r.at === "number" && Number.isFinite(r.at)
              ? r.at
              : ridx;
          return { turn, score, at };
        })
        .filter(Boolean) as Array<{ turn: number; score: number; at: number }>;
      const backend = String(run.backend ?? "").toLowerCase();
      const palette =
        backend === "openai"
          ? OPENAI_COLORS
          : backend === "gemini"
          ? GEMINI_COLORS
          : OTHER_COLORS;
      return { run, points, color: palette[idx % palette.length] };
    })
    .filter((v) => v.points.length > 0);

  const allTimes = pointsByRun.flatMap((s) => s.points.map((p) => p.at));
  const minTime = allTimes.length > 0 ? Math.min(...allTimes) : 0;
  const maxTimeRaw = allTimes.length > 0 ? Math.max(...allTimes) : 1;
  const maxTime = maxTimeRaw > minTime ? maxTimeRaw : minTime + 1;

  const width = 900;
  const height = 420;
  const pad = { l: 56, r: 20, t: 20, b: 40 };
  const chartW = width - pad.l - pad.r;
  const chartH = height - pad.t - pad.b;

  const toX = (at: number) => pad.l + ((at - minTime) / (maxTime - minTime)) * chartW;
  const toY = (score: number) => pad.t + ((100 - score) / 100) * chartH;
  const fmtTime = (ms: number) => {
    try {
      return new Date(ms).toLocaleTimeString();
    } catch {
      return String(ms);
    }
  };

  return (
    <div style={{ padding: 20 }}>
      <h1 style={{ fontSize: 24, fontWeight: 700, marginBottom: 12 }}>
        Goal到達スコアログ
      </h1>
      <div style={{ marginBottom: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button onClick={loadRuns}>再読込</button>
        <button onClick={downloadCsv}>CSVダウンロード</button>
        <button onClick={clearRuns}>ログ削除</button>
        <button onClick={() => importInputRef.current?.click()}>CSV読み込み</button>
        <input
          ref={importInputRef}
          type="file"
          accept=".csv,text/csv"
          style={{ display: "none" }}
          onChange={onImportCsv}
        />
      </div>
      {pointsByRun.length === 0 ? (
        <p>ログがありません。</p>
      ) : (
        <>
          <svg
            viewBox={`0 0 ${width} ${height}`}
            style={{ width: "100%", maxWidth: 980, border: "1px solid #ddd", background: "#fff" }}
          >
            <line x1={pad.l} y1={pad.t} x2={pad.l} y2={height - pad.b} stroke="#333" />
            <line x1={pad.l} y1={height - pad.b} x2={width - pad.r} y2={height - pad.b} stroke="#333" />

            {[0, 25, 50, 75, 100].map((s) => (
              <g key={s}>
                <line
                  x1={pad.l}
                  y1={toY(s)}
                  x2={width - pad.r}
                  y2={toY(s)}
                  stroke="#eee"
                />
                <text x={pad.l - 8} y={toY(s) + 4} textAnchor="end" fontSize="11">
                  {s}
                </text>
              </g>
            ))}

            {[0, 0.25, 0.5, 0.75, 1].map((ratio, idx) => {
              const t = minTime + (maxTime - minTime) * ratio;
              const x = pad.l + chartW * ratio;
              return (
                <g key={`xtick-${idx}`}>
                  <line
                    x1={x}
                    y1={pad.t}
                    x2={x}
                    y2={height - pad.b}
                    stroke="#f4f4f4"
                  />
                  <text x={x} y={height - pad.b + 14} textAnchor="middle" fontSize="10">
                    {fmtTime(t)}
                  </text>
                </g>
              );
            })}

            {pointsByRun.map((series, i) => {
              const d = series.points
                .map((p, idx) => `${idx === 0 ? "M" : "L"} ${toX(p.at)} ${toY(p.score)}`)
                .join(" ");
              return (
                <g key={series.run.runId ?? i}>
                  <path d={d} fill="none" stroke={series.color} strokeWidth={2} />
                </g>
              );
            })}

            <text x={width / 2} y={height - 8} textAnchor="middle" fontSize="12">
              時刻
            </text>
            <text x={14} y={height / 2} textAnchor="middle" fontSize="12" transform={`rotate(-90 14 ${height / 2})`}>
              ゴール到達スコア (%)
            </text>
          </svg>

          <div style={{ marginTop: 12, maxWidth: 980 }}>
            {pointsByRun.map((s, i) => (
              <div key={s.run.runId ?? i} style={{ fontSize: 13, marginBottom: 4 }}>
                <span style={{ display: "inline-block", width: 12, height: 12, background: s.color, marginRight: 8 }} />
                {s.run.runId} / {s.run.backend} / {s.run.scenarioId} / {formatRunDate(s.run)} / records: {s.points.length}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
