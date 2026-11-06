# CLAUDE.md — My Story prototype

Context for Claude Code sessions working on this repo. Read this first.

## What this is

**My Story** is a team project for the Korea University class 기업가정신과기술창업 (Entrepreneurship & Tech Startups).
Bibi builds the working prototype. The next phase is **real-user testing** with feedback data (Go/Stop/Pivot decision), plus a 1-minute demo video.

- Target users: 대학원생 / people with research experience applying to corporate **R&D jobs**.
- Value: an AI interview finds what the user **personally did** in their research, turns it into STAR experience cards with source labels, links them to job-posting competencies, and recommends cover-letter material.
- The team has SSRD / SSAD / UI-UX PDFs (not in this repo). The UI follows the UI/UX design closely (~99%). The "화면 동작" panels in that PDF are design notes, not UI.
- We do **not** need to follow the SSAD architecture strictly (FastAPI/Postgres/queue). The prototype is one static page + Vercel serverless functions. Call this "prototype architecture" in presentations.

## Files

```
mystory-deploy/            ← Vercel Root Directory
├── index.html             the whole frontend (vanilla JS, no build step, Korean UI)
├── pdf.min.js             pdf.js 3.11.174 (reads PDFs in the browser)
├── pdf.worker.min.js
├── api/
│   ├── ai.js              POST /api/ai {task, input} → JSON. Checks ACCESS_CODE header.
│   ├── health.js          GET /api/health → {ok, configured, accessCode}; ?models=1&code=… lists models + pricing
│   ├── fetch-jd.js        POST /api/fetch-jd {url} → {title, company, text}: loads a job-posting page (JobPosting JSON-LD first), blocks private/internal addresses
│   ├── _lib.js            gateway call, robust JSON parsing/retries, shared SYSTEM prompt, helpers
│   └── _tasks.js          the 7 AI task prompts + server-side validation
├── vercel.json            maxDuration 60s for api/ai.js
├── .gitignore
└── README.md              deploy guide for humans
```
Files starting with `_` in `api/` are not endpoints (Vercel convention).

## Deployment (live)

- GitHub: `bbyba/MyStory` (private), branch `main`. Vercel project `mystory-mystory-deploy`, Hobby plan, preset **Other**, no build.
- Live: https://mystory-mystory-deploy.vercel.app  — testers use this. Add `#test` to show ⚡ test tools (Bibi only).
- Push to `main` → Vercel redeploys automatically. Env var changes need **Redeploy**.
- Env vars (set in Vercel, never in code):
  - `FACTCHAT_API_KEY` — KU FactChat key (Sensitive). **Never print, log, commit, or put in index.html.**
  - `FACTCHAT_BASE_URL` = `https://api.baze.co/v1/gateway`
  - `FACTCHAT_MODEL` = `claude-sonnet-5-5` (recommended; same price as claude-sonnet-5) — main tasks
  - `FACTCHAT_MODEL_FAST` = `claude-haiku-5-5` — interview questions, competencies, summary
  - `ACCESS_CODE` — testers type it once (stored in localStorage `mystory-access-code`)

## AI: KU FactChat gateway (llm.korea.ac.kr, by Mindlogic)

- OpenAI-compatible. Endpoint: `POST {BASE}/chat/completions/` — **trailing slash matters**. Auth `Authorization: Bearer <key>` (x-api-key also accepted).
- Docs: https://docs.factchat.kr/docs/korea-seoul/api-gateway/ (models, pricing, authentication, chat-completions pages).
- Free models (gpt-5-nano, SAIT) are **blocked** on the API (403). All calls use Bibi's monthly university credits (5,000/month for students, resets on the 1st).
- Rate limit: 120 req / 60 s per member. Body limit 25 MB.
- Per-call cost would come in `billing.deducted_credit`, but for this account it is **absent (logs show credits:0)** → logs also print `tokens {in,out}` from `usage`. Real usage: check llm.korea.ac.kr.
- Pricing (USD per 1M tokens): sonnet-5 / sonnet-5-5 = 2 in / 10 out; haiku-5-5 = 0.1 / 0.5; opus models are much more expensive — avoid.
- GPT reasoning models may reject `max_tokens`/`temperature`; `_lib.js` retries with `max_completion_tokens` on HTTP 400.

## How the frontend picks the AI

`index.html` → `detectAI()` fetches `api/health`. If `{ok:true, configured:true}` → `CONFIG.AI_MODE="remote"` and calls go to `api/ai`. Otherwise it stays `"mock"` and uses the built-in rule-based `MockAI` (also used on the Claude artifact preview link, where outside fetches are blocked).
`CONFIG.TEST_FILL` = mock mode OR `#test` in the URL → shows ⚡ fill buttons and the ⚡ 테스트 tools button.

## The 7 AI tasks (contract between frontend and server)

Each server task must return the **same JSON shape as `MockAI`** in index.html (see comments there).

| task | model | output |
|---|---|---|
| extractCompetencies {title, company, jd} | fast | {competencies:[{name, quote}]} — quote must be verbatim from JD, else replaced by "(공고에서 직접 찾지 못했어요 — 확인이 필요해요)" |
| analyzeSource {kind, name, pages:[{n,text}]} | main | {topic, findings:[{text, page, excerpt}], notes} — excerpt must exist in the PDF text, else dropped |
| nextQuestion {topic, findings, competencies, transcript, extra} | fast | {done, key, tag, question} — keys: role, decision, verify, job, setback, collab, result (+ "_f" follow-up). Server stops after 7 questions. |
| summarizeInterview {transcript, findings} | fast | {actions, criteria, extra, open} |
| buildStarCard {topic, sourceName, sourceKind, findings, transcript, manual} | main | {title, S, T, A, R, gaps} — sentence = {text, label, ref, team?}. **Labels set by server**: answers → "unverified", paper results → "source"+team. Sentences with numbers the user never said are removed (+ gap note). |
| mapCompetencies {competencies, cards:[{id,title,sentences}]} | main | {links:[{compId, cardId, sentId, strength strong/weak/none, rationale}]} — invalid ids → none; team results never "strong" |
| rankStories {cards, links} | main | {ranking:[{cardId, score, summary, criteria:{relevance, contribution, evidence, specificity, differentiation: {level 높음/보통/보완 필요, reason}}}]} |
| draftStory {jobTitle, company, card:{id,title,sentences:[{part,text,label,team,paper}]}, links:[{comp,quote,sentence}]} | main | {hook, paragraph, questions:[{q,tip}], dropped} — cover-letter paragraph + likely interview questions for one story; sentences with numbers not in the card/cited paper facts are removed (`dropped`) |

## Product rules to keep (from SSRD)

1. Team/paper results are never presented as the user's personal achievement (label 논문 근거 · 연구팀 결과).
2. Never invent numbers, outcomes, or business impact. Unknown → "확인 필요" / 보완 항목.
3. Consent before any content goes to the AI (job input, research materials, manual input).
4. Sentence labels: 논문 근거 (source) / 사용자 확인 (user confirmed) / 확인 필요 (unverified).
5. The user can edit, exclude, reject links, withdraw consent, delete materials or the whole task.

## Frontend notes (index.html)

- Single file: CSS → CONFIG → AI module → MockAI → demo data → state → views (`VIEWS[...]`) → actions (`ACT{...}`) → events.
- Rendering: `render()` rebuilds `#app`; `renderLayer()` draws modal / small popup (`ui.pop`) / drawer / toast. Clicks use `data-act="name"` → `ACT[name]`.
- State: several tasks saved in localStorage key `mystory-proto-v1-tasks` ({tasks, cur}). `S` = open task. Saved per browser only (testers must not use incognito).
- Steps: 01 목표 직무 → 02 연구 자료 → 03 AI 인터뷰 → 04 경험 카드 → 05 직무 연결 → 06 보고서, plus 데이터 관리 and the start screen (task list).
- Common dialogs (UI/UX p.30): 변경한 내용을 저장할까요? (unsaved-changes guard), 응답을 받지 못했어요 (AI failure + retry / 답변 수정), 세션을 다시 확인해 주세요 (task changed in another tab), 자료를 볼 수 없어요 (deleted / purged source).
- Sentence confirm: select a sentence → "맞아요, 확인" (one click) or "수정" (saving marks 사용자 확인); "모두 확인" bar confirms several at once.
- Design tokens: teal #22675E, mint #E5F1EC, cream #F8F7F2, amber #FDF3E3, font Noto Sans KR. Keep the overall design; UI text is Korean.
- `CONFIG.FEEDBACK_URL` — put the Google Form link here (shown on the report screen with the tester's session ID).

## Added on 2026-11-06 (evening)

- **Profile** (sidebar, above 데이터 관리): name, school, major, degree, research field, jobs of interest. Saved in `STORE.profile`. Shown on the report. Only degree/major/field/interest are sent to the AI (`profile` in the /api/ai body → `sys(ctx)` in _tasks.js); name and school are never sent.
- **Delete tasks** on the start screen: trash button per row and swipe-left (`.swipe`), with confirm popup. Empty tasks (no title, posting, sources or interviews) are removed automatically when returning to the task list.
- **Report (06)**: cover (job, applicant, link, date) → "한눈에 보기" coverage table (each required competency → linked story/sentence, or 보완 필요) → one section per selected story: hook, cover-letter paragraph draft (`S.drafts[cardId]`, regenerated only when the card/links/language change — signature `draftSig`), copy / rewrite / edit-in-card buttons, STAR with labels and paper pages, job links, likely interview questions with tips, evidence (interview tags, paper pages and details), gaps. Drafts are made in `ensureDrafts()` when opening the report (one AI call per story). Download = standalone HTML with `REPORT_CSS` (A4 print: one story per page); "PDF로 저장" (window.print) only in remote mode. Warnings shown if the story still has unconfirmed sentences or the server dropped number sentences.
- **Job posting link** on 목표 직무: `S.job.url`, "공고 불러오기" calls `/api/fetch-jd` (remote mode only; demo mode just saves the link). Link is shown on the report. Many Korean job sites need login or render with JS → then the user pastes the text.
- **Language switch** (top bar 한국어 / English, `ui.lang`, localStorage `mystory-lang`): the UI is written in Korean and `translateDOM()` translates rendered text using `EN` (exact) + `EN_RULES` (patterns). User content is never translated. In remote mode `lang` is sent to the server and the AI writes in English; fixed server strings use `T(ctx, ko, en)`. Select `<option>`s keep Korean `value`s. When adding UI text, add its English to `EN` (or a rule).
- Fixed: name clash in buildStarCard (`const T` hid the `T()` helper) — would have broken card creation.

## Paper analysis (2026-11-06, late)

- `analyzeSource` sends the whole paper (references cut; >90k chars → first page + result-heavy pages) and returns `topic, findings, notes, overview{problem, method, experiments}, facts[{id, type, text, page, excerpt}], contribution{text, page}|null`.
- `facts` = research details (hardware, data, model, training, metric, experiment, tool). Every fact/finding/contribution must pass `grounded()` (tolerant to PDF noise, strict on numbers).
- Interview questions get `overview`, `facts`, `contribution` and ask about specific experiments/settings without assuming the user did them.
- `buildStarCard` gets `facts`: details are added only to actions the user said they did; the sentence cites fact IDs → `ref.paper` (shown as "논문 p.N" tag + evidence in the side panel). Numbers allowed = user's numbers + numbers in cited facts; personal Result sentences only user's numbers; team results stay team results.
- The user can exclude facts on the result screen; excluded facts are not sent.

## Status (2026-11-06)

- Done: full frontend, mock AI, real AI via FactChat deployed on Vercel, access code, PDF reading, test tools.
- Just fixed: "AI 응답 형식이 올바르지 않아요" (mapCompetencies failed ~31 s, probably cut-off output) → larger token limits, retry on `finish_reason=length`, tolerant JSON parser, shorter rationale/reason prompts, 25 s retry budget, `jsonError` debug logs (head/tail of the model output) in Vercel Logs.
- Next: confirm the fix on the live site (run a full session at `/#test`), check token usage in Logs, add `FEEDBACK_URL`, pilot with 2–3 people, then real testing. Later: demo video, feedback analysis report.

## Working rules for Claude in this repo

- Never expose the API key. Don't add `.env` files with real values to git.
- Keep `index.html` working in **both** modes (mock and remote).
- When changing a task's output, update both `MockAI` (index.html) and `_tasks.js` so shapes stay identical.
- Test locally with a Vercel-like server if possible (`npx vercel dev` needs login; otherwise serve the folder and route `/api/*` to the handlers).
- Commit messages: short, e.g. `fix: …`, `feat: …`. Push to `main` deploys to production.
