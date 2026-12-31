# content-worker (hagaki template)

`./content/` を Workers Static Assets で配信する最小構成。hagaki の
`HAGAKI_CDN_BASE_URL` が指す先になる。下書き記事は `hagaki/content-worker`
が 404 にする。

## 構成

```
cloudflare.config.ts   # Worker の定義 (名前、workers.dev、ASSETS binding、runWorkerFirst)
wrangler.config.ts     # cf build / cf dev が使う Wrangler bundler の設定 (build.command = hagaki generate, assetsDirectory)
src/index.ts           # createContentApp() — 下書きの遮断だけを担当
content/
├── article/<uuid>/
│   ├── index.mdx      # 記事本体 (frontmatter 必須: slug, uuid)
│   ├── info.json      # ← hagaki generate が生成 (履歴マージ済みメタデータ)
│   ├── assets/        # その記事の画像 (<imageId>.avif)
│   └── og/            # ← scripts/share-images.mjs が生成 (共有カード用の JPEG)
├── categories/        # カテゴリ JSON
├── article.json       # ← hagaki generate が生成
├── slug-index.json    # ← 同上 (slug → uuid)
├── categories.json    # ← 同上
└── related.json       # ← scripts/related.mjs が生成 (uuid → 関連記事)
```

生成物の `*.json` は git 管理外。`cf dev` / `cf build` が `wrangler.config.ts` の
`build.command` で毎回 `hagaki generate` と `scripts/related.mjs` を実行する (単体で作るなら `pnpm run generate`)。`info.json` の履歴は frontmatter の
`modified` と git のコミット履歴をマージしたものなので、浅い clone では git の分が欠ける。

配信 URL は `https://hagaki-content.<subdomain>.workers.dev`
(`<subdomain>` はアカウントの workers.dev サブドメイン)。

| パス | 内容 |
|---|---|
| `/article.json` | 記事一覧 (`hagaki.posts.list()`) |
| `/slug-index.json` | slug → uuid |
| `/article/<uuid>/index.mdx` | 記事本体 (`getBySlug()` / `getByUuid()`) |
| `/article/<uuid>/info.json` | 記事メタデータ |
| `/article/<uuid>/assets/<file>` | 記事の画像 |
| `/article/<uuid>/og/<imageId>.jpg` | 共有カード用の JPEG (サムネイル、なければ最初の画像) |
| `/categories.json` | カテゴリ一覧 |
| `/related.json` | uuid → slug、タイトル、サムネイル (なければ最初の画像)、関連記事 (類似度の高い順に最大 5 件) |

## 関連記事

`scripts/related.mjs` が `hagaki generate` の後に、公開記事のタイトルと本文を
OpenRouter 経由の `qwen/qwen3-embedding-8b` でベクトル化し、コサイン類似度の
上位 5 件を `related.json` に書き出す。下書きは送信しない。
新しい記事と変更した記事だけを API に送り、順位は毎回計算し直す。

| ファイル | 中身 |
| --- | --- |
| `embeddings/<uuid>.json` | 記事 1 件のベクトル。`hash` が本文と一致する間は使い回す |
| `content/related.json` | 記事ごとの上位 5 件と類似度 (`score`) |

どちらも git に置き、内容が変わるとデプロイの最後に CI が `main` へコミットする。
`embeddings/` は配信しない。

`OPENROUTER_API_KEY` が無いビルド (PR、手元) では、未計算の記事があると
`related.json` を更新しない。
本番のデプロイは AWS SSM の `/github/nlkomaru/blog-content/OPENROUTER_API_KEY` を使い、
読めなければ失敗する。

## ローカル開発

Node.js 26.12 以上 (`.node-version`) と pnpm 12 (`packageManager`) を使う。

```sh
pnpm install
pnpm exec cf dev    # hagaki generate → cf dev
```

## deploy

### 初回セットアップ

手元から deploy する場合だけ、`.env` (git 管理外) に Cloudflare の認証情報を入れる。
cf は `.env` から `CLOUDFLARE_*` を読む。

```sh
cp .env.example .env   # CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN を埋める
```

### GitHub Actions

`.github/workflows/deploy.yml` が PR / main への push / 手動実行で型チェックとビルドを行い、
main では本番に deploy する。OpenRouter のキーと Cloudflare の
認証情報は、OIDC ロール `github-actions-ssm-role` で AWS SSM の `/github/nlkomaru/` から読む。

### 手動

```sh
pnpm exec cf build --mode production   # hagaki generate を含む
pnpm exec cf deploy --prebuilt --mode production
```
