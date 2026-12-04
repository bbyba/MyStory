# CLAUDE.md — My Story prototype

Context for Claude Code sessions working on this repo. Read this first.

## What this is

**My Story** is a team project for the Korea University class 기업가정신과기술창업 (Entrepreneurship & Tech Startups).
Bibi builds the working prototype. The next phase is **real-user testing** with feedback data (Go/Stop/Pivot decision), plus a 1-minute demo video.

- Target users: 대학원생 / people with research experience applying to corporate **R&D jobs**.
- Value (after the Dec 2026 pivot): **"직무가 원하는 역량을, 내 경험 속 근거로 찾아주는 자기소개서 준비 서비스"**. One flow: 채용공고 → 성과 중심 AI 인터뷰 → 역량별 매칭표 (근거 문장 · 정량 성과 · 매칭 정도 per required competency). Differentiators vs ChatGPT: the AI asks first when a number or the user's own part is missing; every row has a source; team results are never personal.
- Customer survey (n=10, all 석사과정): problem 4.4/5, ease 4.3, helpfulness 4.3; 90% of complaints were output quality (정확성·구체성 60%, 직무 연관성 30%); vs ChatGPT 70% "비슷함". This drove the pivot below.
- The team has SSRD / SSAD / UI-UX PDFs (not in this repo). The UI follows the UI/UX design closely (~99%). The "화면 동작" panels in that PDF are design notes, not UI.
- We do **not** need to follow the SSAD architecture strictly (FastAPI/Postgres/queue). The prototype is one static page + Vercel serverless functions. Call this "prototype architecture" in presentations.

## Files

```
mystory-deploy/            ← Vercel Root Directory
├── index.html             the whole frontend (vanilla JS, no build step, Korean UI)
├── pdf.min.js             pdf.js 3.11.174 (reads PDFs in the browser)
├── pdf.worker.min.js
├── mammoth.browser.min.js mammoth 1.13.0 (reads .docx in the browser, loaded only when a Word file is chosen)
├── package.json           one dependency: unpdf (server-side PDF text for paper links)
├── api/
│   ├── ai.js              POST /api/ai {task, input} → JSON. Checks ACCESS_CODE header.
│   ├── health.js          GET /api/health → {ok, configured, accessCode}; ?models=1&code=… lists models + pricing
│   ├── fetch-jd.js        POST /api/fetch-jd {url} → {title, company, text, via}: job boards' APIs (Greenhouse, Lever, Workday, LinkedIn guest) → JobPosting JSON-LD → app state (__NEXT_DATA__ etc., e.g. Wanted) → detail iframes (Saramin, JobKorea) → page text; says so when the posting is an image
│   ├── fetch-source.js    POST /api/fetch-source {url} → {kind, name, title, pages, format, via, note?}: arXiv (HTML full text, else PDF), GitHub README, Google Drive, citation_pdf_url pages (ACL, OpenReview, journals), direct PDFs (read with unpdf), else page text / abstract
│   ├── _fetch.js          safe fetch (public addresses only, redirects re-checked, size/time limits), htmlToText, toPages, pdfPages
│   ├── _lib.js            gateway call, robust JSON parsing/retries, shared SYSTEM prompt, helpers
│   └── _tasks.js          the 7 AI task prompts + server-side validation
├── vercel.json            maxDuration 60s for api/ai.js and api/fetch-source.js
├── .gitignore
└── README.md              deploy guide for humans
```
Files starting with `_` in `api/` are not endpoints (Vercel convention).

## Deployment (live)

- GitHub: `bbyba/MyStory` (private), branch `main`. Vercel project `mystory-mystory-deploy`, Hobby plan, preset **Other**, no build.
- Live: https://mystory-mystory-deploy.vercel.app  — testers use this. Add `#test` to show ⚡ test tools (Bibi only).
- Push to `main` → Vercel redeploys automatically. Env var changes need **Redeploy**.
- **AI provider (Dec 2026): Bibi's own OpenAI account.** KU FactChat credits ran out and its free models (Solar Mini 4, SAIT 3 Pro) are not available through the API key (the `/api/health?models=1` list had 60 paid models, no free ones).
  - `OPENAI_API_KEY` — set this and the server uses OpenAI (`https://api.openai.com/v1/chat/completions`) instead of FactChat. Sensitive; never in code.
  - `OPENAI_MODEL` — optional, default `gpt-6-luna` ($0.10 in / $0.50 out per 1M tokens; ~9 calls ≈ $0.01 per full session). `gpt-5.6-luna` / `gpt-6-sol` are the fallbacks if quality is too low.
  - `/api/health` returns `provider: "openai" | "factchat"`; the consent notice in the app names the matching processor.
- FactChat env vars (only used when OPENAI_API_KEY is empty):
  - `FACTCHAT_API_KEY` — KU FactChat key (Sensitive). **Never print, log, commit, or put in index.html.**
  - `FACTCHAT_BASE_URL` = `https://api.baze.co/v1/gateway`
  - `FACTCHAT_MODEL` — leave **empty**: the server picks a free (unlimited, no-credit) model from the gateway's model list — **Solar Mini 4** first, then SAIT 3 Pro (`resolveModel()` in `_lib.js`; fallback id `solar-mini4`). Paid credits ran out in Dec 2026. Per the KU docs (모델별 크레딧 단가, Dec 2026) only Solar Mini 4 and SAIT 3 Pro are unlimited; gpt-5-nano is no longer listed.
  - `FACTCHAT_MODEL_FAST` — leave unset (same model)
  - `FACTCHAT_REASONING` — optional: minimal (default, fastest) / low / medium. Try `low` if answers are too weak; it is slower.
  - `ACCESS_CODE` — testers type it once (stored in localStorage `mystory-access-code`)

## AI: KU FactChat gateway (llm.korea.ac.kr, by Mindlogic)

- OpenAI-compatible. Endpoint: `POST {BASE}/chat/completions/` — **trailing slash matters**. Auth `Authorization: Bearer <key>` (x-api-key also accepted).
- Docs: https://docs.factchat.kr/docs/korea-seoul/api-gateway/ (models, pricing, authentication, chat-completions pages).
- Free models: Solar Mini 4 (Upstage) and SAIT 3 Pro — "무제한(무료)", no credits (docs page 모델별 크레딧 단가). Whether they work through the **API gateway** is not stated in the docs (SAIT returned 403 in Nov 2026) → check `/api/health?models=1&code=ACCESS_CODE` → `modelInUse`, then run one session.
- Rate limit: 120 req / 60 s per member. Body limit 25 MB.
- Per-call cost would come in `billing.deducted_credit`, but for this account it is **absent (logs show credits:0)** → logs also print `tokens {in,out}` from `usage`. Real usage: check llm.korea.ac.kr.
- Pricing (USD per 1M tokens): sonnet-5 / sonnet-5-5 = 2 in / 10 out; haiku-5-5 = 0.1 / 0.5; opus models are much more expensive — avoid.
- Request shape: GPT-5 / o-series get `max_completion_tokens` + `reasoning_effort`; other models (Solar, SAIT…) get `max_tokens` + `temperature`. All get `response_format: json_object`. On HTTP 400 the server retries with the bare minimum request and remembers that model (`plainOnly`) so later calls skip the rejected attempt.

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

## Flow now (Dec 4, 2026): the original 6 steps, improved from the survey
Bibi asked to keep the original 6-step flow (목표 직무 → 연구 자료 → AI 인터뷰 → 경험 카드 → 직무 연결 → 보고서). Improvements kept inside it:
- AI 인터뷰 uses the competency engine described below (one question per required competency + rule-based "AI가 먼저 물어요" follow-ups for missing number / own part) with the live "요구 역량 확인 현황" panel. Next button = 답변 요약 보기 (old summary → card flow).
- Every card sentence keeps `ref.tag` = the competency question it answered; `mapCompetencies` (server prompt + MockAI) prefers sentences from that competency's question.
- MockAI.summarizeInterview / buildStarCard / mapCompetencies have a branch for this transcript shape (`isCompInterview`), else the old keyed logic.
- 직무 연결: summary card (`mapSummaryHTML`: N/M competencies with own action + number, chips → 질문 하나 더, legend), table columns 공고의 요구 역량 | 나의 행동 | 수치로 보인 성과 (`metricFor`, never team results) | 연결.
- 보고서 overview table: 요구 역량 | 근거 문장 | 수치로 보인 성과 | 연결.
- The 3-step `match` view, `buildTable`, `matchRow`, `planQuestion` code still exists; only `planQuestion` is used in the flow. No timer anywhere.

## Reading, matching and questions (Dec 5, 2026)
Goal: test with any job posting and any paper.
- **Links**: 연구 자료 has a paper-link box (`fetchSource` → `/api/fetch-source`). GitHub URLs load the README automatically in remote mode. Uploads take PDF (up to 200 pages, 40 MB), .docx (mammoth), .txt/.md. Non-PDF sources are split into ~3,500-char parts (`textPages` / `toPages`); the result page says "p." means a part there. `capPages` keeps what is sent under ~550k chars (`/api/ai` accepts 700k).
- **Long papers / theses** (`prepareDoc` in _tasks.js): removes running headers/footers and page numbers, joins hyphenated words, cuts the reference list (keeps appendix and author-contribution text after it), splits into ~1,500-char segments tagged with their section (`headingOf`). Under 50k chars everything is sent; above it, abstract/intro/conclusion are always kept and the rest is ranked by section weight (fades after a few pages so a missed heading cannot make 20 pages look like the abstract), result/setup keywords, numbers and the job's competency words, up to 42k chars, in document order with […] gaps.
- `analyzeSource` gets `comps` (the confirmed competencies) and asks for job-relevant facts first.
- **Competencies**: each has `type` (required/preferred, decided from the posting's section headings when possible), `keywords` (only words that really appear in the posting) and `evidence` (what would prove it). Near-duplicates are merged; required first; 4–6 items. Shown on 역량 확인 as 필수·업무/우대 tags and keyword chips.
- **Questions** (`planQuestion`): picks the paper facts and experiments that match the competency (`relevantFacts`), uses them in the main question; follow-ups (`why`: own / num / more) are now AI-written and quote the user's last answer. Rejected and replaced by templates if the question adds a number, has no link to the competency, repeats an earlier question, or asks several things.
- **Matching** (`mapCompetencies`): rule-ranked candidate sentences per competency (asked under it, posting keywords, own action, number) are passed as hints; if the model links nothing but a strong candidate exists it is linked as weak (`auto:true`). Links carry `hits` = posting keywords found in the sentence; 직무 연결 shows them as ✓ chips. The live table also uses sentences from other answers that mention a competency's keywords (`relatedFor`).
- Tests (container only): `t2/parse.test.js` (link parsers), `t2/doc.test.js` (thesis selection), `t2/tasks.test.js` (tasks with a fake model).

## (Superseded) 3-step flow (Dec 2026 pivot)

- Sidebar steps: **01 채용공고** (job-input, job-review, src-select, src-result…) → **02 성과 인터뷰** (interview) → **03 역량 매칭표** (match). Old views (summary, cards, card, map, rank, report) still exist in code but the flow no longer routes to them.
- Research material is **optional**: `src-select` has "자료 없이 시작" (`skipSource` → source kind `"none"`; the interview then asks an intro question about the research first).
- Interview engine is client-side (`nextStep(e)` in index.html): intro (only without material) → one **main** question per active competency (AI `planQuestion`, falls back to `templateQ`) → at most one **follow-up** per competency, decided by rules, not AI: `own` when the answer has no personal-work signal (`hasOwn`), `num` when it has no measurable change (`hasMetric`). Follow-ups are shown as "AI가 먼저 물어요". `askMore` (matching table "질문 하나 더") sets `e.forceComp` → follow-up `more`.
- Live table: right side of the interview shows each competency with a rule-based row (`ruleRow`: `actionFrom`, `metricFrom`, `levelOf`).
- "역량별 매칭표 만들기" → `buildTable()` calls `matchRow` **in parallel** for competencies whose answers changed (`sigFor`), keeps rule rows if a call fails, sets `S.doneAt` (only used to unlock step 3; no timer is shown).
- Sidebar step names match slide 5: 채용공고 입력 / 성과 중심 AI 인터뷰 / 역량별 매칭 결과.
- Matching table view `match`: summary card (`matchSummaryHTML`: "N / M 요구 역량을 본인 행동과 수치로…", progress bar, chips for competencies to improve → 질문 하나 더, 강/중/약/보완 필요 legend), table (요구 역량 + 공고 문구 | 내 근거 문장 | 정량 성과 | 매칭 정도 강/중/약/보완 필요 + reason | 출처), per-row 수정 (`editRow`, user's own text allowed) and 질문 하나 더, team results card (paper findings, never in the table), cover-letter paragraph + likely questions (`makeDraft` → `draftStory` with `draftFromTable()`), copy (`tableText`), download (`matchDocHTML`, standalone HTML), print.
- New AI tasks (server `_tasks.js` + `MockAI`):
  | task | output |
  |---|---|
  | planQuestion {comp:{name,quote}, jobTitle, topic, facts:[{text}], recent} | {question, fallback?} — question rejected (→ template) if it has numbers not in the inputs, wrong length, no Korean in ko mode |
  | matchRow {comp, answers:[text], context, facts:[{id,text,page,excerpt}], topic} | {sentence, metric, level strong/partial/weak/none, reason, facts:[ids]} — numbers checked against answers (+ cited facts); metric falls back to `metricFrom`; **level is decided by rules, the model can only lower it**; a fact is kept only if the sentence mentions it |
- `extractCompetencies` now drops non-skills (급여, 근무지, 전형, 병역…) and degree-only lines, maps paraphrased quotes back to the closest real JD line, and falls back to the JD's own bullet lines when the model fails.
- `analyzeSource`: sends at most ~45k chars (abstract/contributions/results/setup pages first), findings have `kind` result/claim/contribution.
- Same rules exist twice — keep in sync: `hasOwn`/`ME_RE`/`DID_RE`/`TEAM_RE`, `CHANGE_RE`, `metricFrom`, `actionFrom`, `levelOf` in index.html and api/_tasks.js.
- Local test: `/home/claude/test/harness2.js` style — fake gateway that rejects `temperature`/`max_tokens` for gpt-5 models and returns invented numbers to check the guards.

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
