# agent.md — エージェント定義と実装ガイド

目的
- 本書はシナリオ内でのエージェント（NPC）の定義、振る舞い、バックエンド／モデルの指定、実行フロー、デバッグ上の注意点をまとめたものです。
- 実装ファイルの参照先: lib/providers/*, pages/api/multi-agent.ts, components/ChatPanel.tsx, pages/index.tsx, public/scenarios/

エージェント定義（scenario.json 内）
- 推奨フィールド（各 member オブジェクト）
  - id: string — 一意ID（例: "commander"）
  - name: string — 表示名
  - role: string — 役割・肩書き
  - persona?: string — LLMに渡すペルソナ記述
  - avatar?: string — public/scenarios/<ID>/ 配下の画像ファイル名
  - backend?: "openai" | "gemini" | "ollama" — このメンバー専用のプロバイダ
  - model?: string — backend内で使用するモデル名（例: "gpt-4o"）
  - supervisorId?: string — 発言制御や権限がある場合の上位エージェントID
- 例:
  {
    "id": "GEMINI",
    "name": "GEMINIさん",
    "role": "ディベート参加者",
    "avatar": "legal.png",
    "backend": "gemini",
    "model": "gemini-2.5-flash"
  }

モデル選択の優先順位
1. member.backend / member.model があればそれを最優先
2. scenario 側でデフォルト指定があれば次に使用
3. UI（pages/index.tsx の backend/ollamaModel）で選択された値が最後のフォールバック

メッセージ型（types/index.ts）
- Message 型に backend?: Backend, model?: string を付与しておく
- これにより UI やログで「どのバックエンド／モデルで生成された発言か」を保持できる

発言生成フロー（概略）
1. UI が runMultiAgent を呼び出す（pages/index.tsx / ChatPanelから）
2. runMultiAgent は各メンバーの backend/model を決定し、lib/providers/* の該当プロバイダを呼ぶ
3. 各プロバイダは buildMessages を使って system / behavior / persona / knowledge 等を統合した messages 配列を作成
4. API 呼び出し（同期またはストリーム）で応答を受け、Message に backend/model を付与して append する
- 実装参照: lib/providers/openai.ts, lib/providers/gemini.ts, lib/providers/ollama.ts
- サーバ側集約: pages/api/multi-agent.ts

ストリーミング（SSE / delta）
- SSE 受信(onDelta) でも各デルタや最終メッセージに backend/model を付与する
- UI 側はメッセージごとのメタを参照してバッジ表示やログ解析を行う

Structured モード（JSON Schema / AJV）
- pages/api/multi-agent.ts の structured フラグにより、全文取得→extractJson→AJV検証→SSE返却 の流れで構造化応答を処理
- スキーマは文字列で渡し、pattern などは scenario の members から動的生成できる

UI・表示関連
- Avatar 要素（.avatar）には data-backend / data-model（あるいは data-badge）属性を付与し、CSS の疑似要素(::after)でバッジ表示
- styles/globals.scss に --badge-color-* を定義して属性ごとに色分け
- attr() のブラウザ差分に注意。複数属性を組み合わせる場合は前処理で data-badge を作るのが確実

重要な注意点・デバッグ
- 日本語IME対応: composing / onCompositionStart / onCompositionEnd のロジックは絶対に変更しないこと（入力破壊を防ぐ）
- グローバルキー（Cmd/Ctrl+Enter）経由の古い backend を送信する問題:
  - 原因: グローバルイベントハンドラが古いクロージャを参照している
  - 対処法:
    - runMultiAgent を useRef に保持して最新参照を呼ぶ
    - あるいは runMultiAgent を useCallback 化し、グローバルハンドラ登録の useEffect の依存に入れて再登録する
- デバッグ手順:
  - runMultiAgent の API POST 前に console.log(payload) を入れて payload.backend を確認
  - SSE の onDelta でもデルタ内容と meta をログ出力

シナリオにエージェントを追加する手順
1. public/scenarios/<ID>/ に画像を置く（任意）
2. public/scenarios/<ID>/scenario.json の members に新しいオブジェクトを追加（上記フィールドを参照）
3. UI でシナリオを選択して動作を確認

運用メモ・ファイル参照
- 実装箇所
  - providers: lib/providers/*.ts
  - サーバ: pages/api/multi-agent.ts
  - UI: components/ChatPanel.tsx, components/MainPanel.tsx, components/ModelSelectorPanel.tsx
  - ページ: pages/index.tsx
- 詳細実装や設計方針は coding-note.md にまとめてあるため、仕様変更前に必ず参照すること

最終更新: YYYY-MM-DD
```

（必要に応じて各セクションをさらに詳細化します。特に「発言生成フロー」と「デバッグ手順」は実装者の要望に合わせて深堀り可能です。）

2) README.md（簡略版案）

```markdown README.md
# Chat commander — Multi-Agent Meeting Simulator (簡略版)

概要
- 多人数エージェント（NPC）による会議型チャットシミュレータ（Next.js + TypeScript）。
- OpenAI / Google Gemini / Ollama をプロバイダとして利用可能。
- シナリオは JSON（public/scenarios/<ID>/scenario.json）で管理。

主要機能
- 複数NPCのロールプレイ会議シミュレーション
- OpenAI / Gemini / Ollama の切替対応
- ストリーム表示（SSE）と構造化（Structured）出力対応
- 日本語IME入力対応（重要）

素早い開始手順
1. リポジトリをクローン
   git clone <repo>
2. 依存インストール
   npm install
3. 開発サーバ起動
   npm run dev
4. ブラウザで http://localhost:3000 を開く

シナリオ編集 (簡単)
- 追加: public/scenarios/<ID>/scenario.json に members / initialMessages 等を定義
- avatar は同フォルダに置き、members[].avatar にファイル名を指定

開発・重要注意
- 日本語IME関連の composing ロジックは絶対に変更しないこと（coding-note.md を必ず参照）
- 実装の詳細・設計方針は coding-note.md にまとめています（型定義、providers、モデル選択周りの注意など）

参照
- 詳細設計・注意点: coding-note.md
- 主要実装ファイル:
  - lib/providers/
  - pages/api/multi-agent.ts
  - components/ChatPanel.tsx, MainPanel.tsx
  - pages/index.tsx

追加の変更やファイル作成を希望する場合は「Agent モード」に切り替えて実際にファイルを作成／更新できます。