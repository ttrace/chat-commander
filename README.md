# Chat commander — Multi-Agent Meeting Simulator

プロジェクト概要
- 多人数エージェント（NPC）による会議型チャットシミュレーター。
- Next.js + TypeScript をベースに、OpenAI / Google Gemini / Ollama など複数の LLM プロバイダを切り替えて利用できます。
- シナリオは JSON で管理し、各 NPC は個別に backend/model を持てます（同一会議で複数プロバイダを併用可能）。

前提
- Node.js（推奨: 16+ / プロジェクトに合わせて適宜）
- 各 LLM のAPIキー等（必要に応じて .env に設定）

簡単な導入手順
1. リポジトリをクローン
   - `git clone <repo-url>`
2. ルートへ移動して依存をインストール
   - `cd <repo>`
   - `npm install`
3. 環境変数を用意
   - `.env.example` を参照して `.env` を作成し、必要な API キー等を設定
4. 開発サーバーを起動
   - `npm run dev`
5. ブラウザでアクセス
   - http://localhost:3000

主要ファイル（参照先）
- pages/index.tsx — ページ／UI のエントリ。モデル選択状態やシナリオの読み込みを管理
- components/ — MainPanel / ChatPanel / ModelSelectorPanel 等の UI
- lib/providers/ — OpenAI / Gemini / Ollama 各プロバイダの実装と messages 組み立て
- pages/api/multi-agent.ts — マルチエージェント実行のサーバ側エンドポイント
- agent.md — エージェント仕様・実装ガイド（詳細はここを参照）
- coding-note.md — 開発上の注意点・設計方針（必読）

シナリオの追加・編集（public/scenarios）
- シナリオは `public/scenarios/<ID>/scenario.json` に配置します。
- シナリオフォルダには必要な avatar 画像も同一フォルダに置き、members[].avatar にファイル名を指定してください。
- 最小構成の例（JSON は概要。実際は scenario.json に記述）：
    {
        "id": "example_scene",
        "title": "サンプル会議",
  "members": [
            {
                "id": "commander",
                "name": "司令官",
                "role": "指揮",
                "avatar": "commander.png",
                "backend": "openai",
                "model": "gpt-4o"
            },
            {
                "id": "advisor",
                "name": "顧問",
                "role": "助言",
                "avatar": "advisor.png"
            }
  ],
  "initialMessages": [
            { "who": "system", "text": "会議を開始する。" }
        ]
}

- メンバーごとに `backend` / `model` を指定すれば、その発言は指定のプロバイダで生成されます。指定がない場合は UI の選択（pages/index.tsx のデフォルト）を使用します。

重要な注意点
- 日本語 IME 対応のための composing / onCompositionStart / onCompositionEnd のロジックは絶対に変更しないでください（入力挙動が破壊されます）。
- グローバルキー（Cmd/Ctrl+Enter 等）から実行した際に古い model/backend を送ってしまう既知の問題があります。詳細と対処は coding-note.md を参照してください。
- バッジ表示やメッセージのメタには Message 型の `backend` / `model` を利用しています。既存コードの追加・変更時は型に注意してください。

さらに詳しい設計・実装方針
- エージェント仕様や発言フロー、デバッグ手順などは `agent.md` と `coding-note.md` にまとめています。実装・仕様変更前に必ず参照してください。
