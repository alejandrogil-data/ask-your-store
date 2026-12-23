# Ask your store

Chat with a Shopify store's data. Every answer is backed by a SQL query you can see, and every number in the answer is checked against the rows that query returned. Anything the model cannot back with data is flagged in the answer.

**Live demo:** https://ask-your-store.netlify.app (synthetic data of a small candle store, 7,763 orders over 24 months)

![Ask your store: the model answers a reorder question with a table, every number verified against the SQL query shown in the Evidence panel](docs/screenshot.png)

## What it does

- **Tool calling, not guessing.** The model gets two tools: `run_sql` (read-only SQLite) and `search_docs` (the store's policies, catalog and metric definitions). It has to query for every number; the system prompt forbids arithmetic "in its head".
- **Retrieval over the store's documents.** A small BM25 index over markdown docs (shipping policy, refund policy, discount codes, reorder rule, how ROAS / CAC / days of cover are defined) so the model follows the store's own definitions instead of generic ones.
- **Answer verification.** After the final answer, the app extracts every number from the text and looks for it in the tool results (allowing rounding, thousands separators, percentages and "26.1k"-style shorthand). Numbers that do not appear are highlighted and counted in a warning badge.
- **Evidence panel.** Each query, its row count, the first rows and a small bar chart when the result is a list of labels and values; each document passage used.
- **Everything runs in the browser except the model call.** The database (SQLite, via sql.js/WebAssembly, loaded from cdnjs) and the document index load into the page. A 60-line serverless function forwards the chat to the model provider so the API key never reaches the browser; it enforces a daily call limit. Visitors can also paste their own free key and bypass the shared one.
- **Provider-agnostic, with failover.** Any OpenAI-compatible chat completions endpoint with tool calling: Groq (free tier), Google Gemini (free tier, OpenAI-compatible endpoint), Cerebras, OpenAI, Mistral, OpenRouter... Up to three providers can be configured; when one answers 429 (free tier exhausted) or 5xx, the next one takes the call, and the page itself waits out a 429 and retries before showing an error.

## How the pieces fit

```
browser                                     Netlify function              model provider
┌──────────────────────────────┐    POST /api/chat    ┌───────────┐       ┌──────────┐
│ app.js  UI                   │ ───────────────────► │ chat.mjs  │ ────► │ Groq /   │
│ core.js tool loop, verifier  │ ◄─────────────────── │ key, caps │ ◄──── │ Gemini … │
│ sql.js  SQLite in WebAssembly│   assistant message  └───────────┘       └──────────┘
│ docs.json  BM25 index        │
└──────────────────────────────┘
tool calls (run_sql, search_docs) are executed locally, results go back to the model
```

## Repository layout

```
public/              the static site
  index.html, app.js, styles.css      UI
  core.js            engine: SQL guard, BM25 search, tool definitions, loop, number verification
  mock.js            scripted model for the automated UI check (?mock=1)
  data/store.sqlite.gz    the demo database (SQLite, gzipped); store.sqlite and store.json are built at deploy
  data/docs.json     the store documents, chunked by section
netlify/functions/chat.mjs   the proxy to the model provider
netlify.toml         publish folder, functions folder, the one build step
knowledge/*.md       store policies, catalog, metric definitions (source of docs.json)
scripts/build_db.py  CSV exports -> SQLite (+ .gz, store.json) and docs.json
scripts/export_csv.py   the inverse: SQLite -> Shopify-style CSV exports (how to get the demo CSVs)
scripts/make_fallback.mjs   deploy step: .gz -> store.sqlite + store.json
examples/questions.md   questions the demo answers well
tests/               node --test suite with a scripted model (no API key needed)
```

## Run it with your own store

1. Export from Shopify: Orders (with line items) and Products; add a daily ad-spend CSV and a monthly fixed-costs CSV if you have them. Put them in `examples/exports/` with the same column names as the demo files (run `python scripts/export_csv.py` once to see the demo files), or adapt the mapping in `scripts/build_db.py`.
2. `python scripts/build_db.py examples/exports` builds `public/data/store.sqlite`, `.gz`, `store.json` and `docs.json`.
3. Edit the files in `knowledge/` so the policies and definitions are your store's, then rebuild.
4. Deploy (below).

## Deploy for free in 10 minutes

1. Create a free API key at one provider:
   - **Groq:** console.groq.com → API Keys. No card. Default model `openai/gpt-oss-120b` (tool calling, ~1,000 free requests/day).
   - **Google Gemini:** aistudio.google.com → Get API key. Set `LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai` and `LLM_MODEL=gemini-2.5-flash`.
   Free tiers change often; both were enough for a demo at the time of writing (a few hundred calls a day).
2. Push this repository to GitHub and in Netlify choose **Add new project → Import an existing project → GitHub**. Build command: leave empty. Publish directory: `public`. Netlify picks up `netlify.toml` and the function.
3. In the Netlify project: **Site configuration → Environment variables**, add `LLM_API_KEY` (and `LLM_BASE_URL`, `LLM_MODEL` if not Groq). Optional: a second and third provider as `LLM2_API_KEY` / `LLM2_BASE_URL` / `LLM2_MODEL` (and `LLM3_*`), tried in `LLM_ORDER` (default `1,2,3`) when the previous one is rate-limited; `DAILY_LIMIT` (default 300 calls/day for the whole site, counted with Netlify Blobs); `ALLOWED_ORIGIN=https://your-site.netlify.app`.
4. Deploy. The page works without the key too: visitors can use their own key from **Settings**.

## Tests

```
npm install
npm test
```

Sixteen tests cover the SQL guard, the provider failover, the views (including the monthly P&L), document search, number extraction, the verifier (rounded numbers accepted, invented numbers flagged), the full tool loop with a scripted model, and the planted findings of the demo data (TikTok Ads below break-even ROAS, the best seller under its reorder point).

## Honest limits

- The verifier checks that each number appears in a query result; it cannot check that the model picked the right query for the question. Read the SQL in the evidence panel for anything that matters.
- The model chooses the SQL, so two phrasings of a question can produce different queries. The metric definitions in `knowledge/` reduce that; put the definitions you care about there.
- Free model tiers are rate-limited and change without notice (Groq cut gpt-oss-120b to 100 requests and 200K tokens per day, 8K tokens per minute, in December 2026). The demo answers a question in 2 to 5 model calls, so the shared keys cover a few dozen questions a day; the own-key option always works.
- The demo data is synthetic (13 SKUs, 24 months), generated for a portfolio dashboard. The store, products and customers are fictional.

## License

MIT. The page loads sql.js 1.13.0 (MIT) from cdnjs at runtime.

Built by Alejandro Gil, data analyst in Buenos Aires. Freelance work: https://www.upwork.com/freelancers/~01a4870779419df608
