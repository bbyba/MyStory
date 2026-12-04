# My Story — deploy with the KU FactChat AI

This folder is the whole app. It runs on Vercel (free plan):

```
index.html            the app (same screens as the prototype)
pdf.min.js            PDF reader (runs in the browser)
pdf.worker.min.js
api/ai.js             server: the 7 AI tasks → FactChat gateway   (your API key is used only here)
api/health.js         server: "is AI connected?" + list your models
api/fetch-jd.js       server: load a job posting from a link (공고 불러오기)
api/fetch-source.js   server: load a paper / GitHub README from a link (링크 불러오기)
package.json          server dependency (unpdf, reads PDFs from paper links) — Vercel installs it automatically
api/_lib.js           gateway call + shared rules for the AI
api/_tasks.js         the 7 prompts and the checks on each answer
vercel.json           gives the AI calls up to 60 seconds
```

When the page finds `api/health`, it switches from the demo AI to the real AI by itself.
Opened anywhere else (for example the Claude preview link), it keeps using the demo AI.

---

## 1. Get the API key (llm.korea.ac.kr)

1. Log in → open **API Gateway** → **+ Create API Key**.
2. Copy the key right away. It is shown only once. Do not paste it into chat, slides or GitHub.
3. Copy the **Gateway URL (Base URL)** shown on the same page.
4. Note 1–2 model IDs from the model dropdown, for example a good model for writing and a cheaper one.

## 2. Put the folder on GitHub (private repo)

Web only, no git needed: github.com → **New repository** → Private → **uploading an existing file** →
drag in everything in this folder (keep the `api` folder) → **Commit**.

## 3. Deploy on Vercel

1. vercel.com → log in with GitHub → **Add New… → Project** → pick the repo → **Deploy**.
   (Framework preset: **Other**. No build command.)
2. Project → **Settings → Environment Variables**, add either **A** or **B**.

**A. Your own OpenAI account (current setup)**

| Name | Value |
|---|---|
| `OPENAI_API_KEY` | your key from platform.openai.com → API keys (tick **Sensitive**) |
| `OPENAI_MODEL` | optional — default `gpt-6-luna` (cheapest current model, about $0.01 per full session) |
| `ACCESS_CODE` | recommended, e.g. `MYSTORY2026` — testers type it once |

When `OPENAI_API_KEY` is set, the FactChat variables below are ignored.

**B. KU FactChat gateway**

| Name | Value |
|---|---|
| `FACTCHAT_API_KEY` | the key from step 1 |
| `FACTCHAT_BASE_URL` | `https://api.baze.co/v1/gateway` (KU docs) — if your API key page shows a different Gateway URL, use that one. No trailing `/` |
| `FACTCHAT_MODEL` | leave **empty** → the server picks a free KU model automatically (Solar Mini 4, else SAIT 3 Pro). Only set it to force a specific model id |
| `FACTCHAT_MODEL_FAST` | leave empty (same model) |
| `FACTCHAT_REASONING` | optional: `minimal` (default, fastest) or `low` (a bit better, slower) |
| `ACCESS_CODE` | optional but recommended, e.g. `MYSTORY2026` — testers type it once |

3. **Deployments → ⋯ → Redeploy** so the new settings are used.

## 4. Check it works

- `https://<your-app>.vercel.app/api/health` → should show `"configured":true`
- `https://<your-app>.vercel.app/api/health?models=1&code=<ACCESS_CODE>` → `modelInUse` shows the model the app uses, `models` lists the IDs your key can call.
  `<ACCESS_CODE>` is the tester code you set in Vercel (not the API key).
- Open the app, run one full session yourself.
- Vercel → project → **Logs**: every AI call prints its `credits` (from the gateway's `billing.deducted_credit`). Add them up for one session
  (about 13 calls) and multiply by the number of testers to check it fits your 5,000 monthly credits.

| Error shown in the app | Meaning → fix |
|---|---|
| AI 게이트웨이 오류 401 | wrong / missing key → step 3 |
| AI 게이트웨이 오류 403 | your key can't use this model → check the list at `/api/health?models=1&code=…` |
| AI 게이트웨이 오류 404 | wrong model ID or Base URL → step 4 |
| AI 게이트웨이 오류 402 / 429 | credits used up / too many calls → wait or lower usage |
| AI 응답 시간이 초과됐어요 | model too slow → try a faster model |

## Keeping the key private

- The key lives **only** in Vercel → Settings → Environment Variables (tick **Sensitive** when you add it).
- It is never in `index.html`, never in the GitHub repo, never in screenshots, slides or chat.
- The browser only talks to `/api/ai`; the server adds the key. Testers can't see it, even with developer tools.
- The server logs never print the key.
- Keep the GitHub repo **private**, and set `ACCESS_CODE` so strangers who find the link can't spend your credits.
- If the key ever leaks: llm.korea.ac.kr → API Gateway → revoke it → create a new one → update it on Vercel → Redeploy.

## 5. Share with testers

- Send `https://<your-app>.vercel.app` and the access code.
- Test buttons (⚡ 예시로 채우기, ⚡ 테스트) are hidden on the real link. For yourself, open the link with `#test` at the end.
- Answers are saved in each tester's own browser only. Ask testers not to use incognito/private windows.
- To set the feedback form: in `index.html`, fill `FEEDBACK_URL: ""` with your Google Form link and upload again.

## What the server checks (so the AI cannot make things up)

- Competency quotes must exist word-for-word in the job posting, otherwise they are marked "확인 필요".
- Paper results must be copied exactly from the PDF text, otherwise they are dropped.
- STAR sentences with numbers the user never said are removed (and a 보완 항목 explains it).
- Paper/team results are always labeled 논문 근거 · 연구팀 결과 and never counted as strong personal evidence.
- Sentences from interview answers start as 확인 필요 until the user confirms them.
- The interview stops after 7 questions to keep credit use predictable.
