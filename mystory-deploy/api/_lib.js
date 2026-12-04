/* Shared code for the My Story AI server (Vercel serverless functions).
   Files starting with "_" are not turned into endpoints by Vercel.

   Settings (Vercel → Project → Settings → Environment Variables):
     Option A — your own OpenAI account (used when OPENAI_API_KEY is set):
     OPENAI_API_KEY     required. Your OpenAI API key (platform.openai.com → API keys). Never put it in index.html.
     OPENAI_MODEL       optional. Default gpt-6-luna (cheapest current OpenAI model: $0.10 in / $0.50 out per 1M tokens)
     Option B — KU FactChat gateway:
     FACTCHAT_API_KEY   required. Your FactChat (llm.korea.ac.kr) API key. Never put it in index.html.
     FACTCHAT_BASE_URL  the Gateway URL shown on the API key page
                        (default from the KU docs: https://api.baze.co/v1/gateway)
     FACTCHAT_MODEL     optional model id. If empty, the server picks a free (unlimited) KU model from the gateway's
                        model list: Solar Mini 4 first, then SAIT 3 Pro.
     FACTCHAT_MODEL_FAST optional model id for simple tasks (questions, competencies). Default = the main model
     FACTCHAT_REASONING optional, for GPT-5 / o-series models: minimal | low | medium | high (default minimal = fastest)
     ACCESS_CODE        optional. If set, testers must enter this code once before using the AI.
*/

const OPENAI = !!(process.env.OPENAI_API_KEY || "").trim();
const PROVIDER = OPENAI ? "openai" : "factchat";
const BASE = OPENAI ? (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "") : (process.env.FACTCHAT_BASE_URL || "https://api.baze.co/v1/gateway").replace(/\/+$/, "");
const KEY = OPENAI ? process.env.OPENAI_API_KEY.trim() : (process.env.FACTCHAT_API_KEY || "");
const MODEL = OPENAI ? ((process.env.OPENAI_MODEL || "").trim() || "gpt-6-luna")
  : (process.env.FACTCHAT_MODEL || "").trim();                    // FactChat: "" = pick a model automatically
const MODEL_FAST = (OPENAI ? (process.env.OPENAI_MODEL_FAST || "") : (process.env.FACTCHAT_MODEL_FAST || "")).trim();
const CHAT_PATH = OPENAI ? "/chat/completions" : "/chat/completions/";   // KU gateway needs the trailing slash
const MODELS_PATH = OPENAI ? "/models" : "/models/?type=llm";
// Free (unlimited, no credits) KU FactChat models, in order of preference (docs: 모델별 크레딧 단가, Dec 2026)
// FactChat: free (unlimited) models first, then the cheapest capable paid ones. Your key's list (Dec 2026)
// had no free models, so in practice this picks claude-haiku-5-5 or gpt-6-luna.
const FREE_MODELS = [/solar[-_\s.]*mini[-_\s.]*4/i, /sait[-_\s.]*3[-_\s.]*pro/i, /sait/i, /^claude-haiku-5-5$/i, /^gpt-6-luna$/i];
const FALLBACK_MODEL = "claude-haiku-5-5";
const EFFORT = (process.env.FACTCHAT_REASONING || "minimal").trim();
// GPT-5 and o-series are reasoning models: they take max_completion_tokens (which also covers hidden
// reasoning tokens), no temperature, and an optional reasoning_effort.
const isReasoning = m => /^(gpt-[5-9]|o\d)/i.test(String(m));
const ACCESS_CODE = process.env.ACCESS_CODE || "";

/* ---------- which model ---------- */
async function listModels() {
  const r = await fetch(BASE + MODELS_PATH, {headers: {"Authorization": "Bearer " + KEY}});
  const j = await r.json().catch(() => ({}));
  return {status: r.status, data: Array.isArray(j.data) ? j.data : [], raw: j};
}
let resolved = null;   // cached per server instance
async function resolveModel() {
  if (MODEL) return MODEL;
  if (resolved) return resolved;
  try {
    const {data} = await listModels();
    for (const re of FREE_MODELS) {
      const hit = data.find(m => re.test(String(m.id || "")) || re.test(String(m.name || m.display_name || "")));
      if (hit && hit.id) { resolved = hit.id; break; }
    }
  } catch (e) {}
  if (!resolved) resolved = FALLBACK_MODEL;
  console.log(JSON.stringify({modelResolved: resolved}));
  return resolved;
}

/* ---------- gateway call ---------- */
async function post(body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 55000);
  try {
    return await fetch(BASE + CHAT_PATH, {
      method: "POST",
      signal: ctrl.signal,
      headers: {"Content-Type": "application/json", "Authorization": "Bearer " + KEY},
      body: JSON.stringify(body)
    });
  } catch (e) {
    throw new Error(e.name === "AbortError" ? "AI 응답 시간이 초과됐어요" : "AI 게이트웨이에 연결하지 못했어요");
  } finally { clearTimeout(timer); }
}

async function chat({system, user, fast = false, maxTokens = 1500, temperature = 0.3, json = false}) {
  if (!KEY) throw new Error("FACTCHAT_API_KEY is not set on the server");
  const main = await resolveModel();
  const model = fast && MODEL_FAST ? MODEL_FAST : main;
  const base = {model, messages: [{role: "system", content: system}, {role: "user", content: user}]};
  const extras = {};
  if (json) extras.response_format = {type: "json_object"};      // makes OpenAI models return valid JSON
  const minimal = isReasoning(model) ? {...base, max_completion_tokens: Math.max(maxTokens * 4, 5000)} : {...base, max_tokens: Math.max(maxTokens * 2, 2500)};
  if (plainOnly.has(model)) return finish(await post(minimal));
  let body;
  if (isReasoning(model)) {
    body = {...base, ...extras, max_completion_tokens: Math.max(maxTokens * 4, 4000)};
    if (EFFORT) body.reasoning_effort = EFFORT;
  } else body = {...base, ...extras, max_tokens: Math.max(maxTokens * 2, 2500), temperature};
  let r = await post(body);
  if (r.status === 400) {
    // the gateway or model rejected an optional parameter (JSON mode, reasoning, temperature) → retry with the minimal
    // request, and remember it so later calls to this model skip the rejected attempt
    r = await post(minimal);
    if (r.ok) plainOnly.add(model);
  }
  return finish(r);
}
const plainOnly = new Set();
async function finish(r) {
  const raw = await r.text();
  if (!r.ok) {
    const hint = r.status === 429 && /quota|billing/i.test(raw) ? " (OpenAI 결제 잔액 부족 — platform.openai.com → Billing)" : r.status === 401 ? " (API 키 확인)" : r.status === 403 ? " (무료 모델이거나 사용 권한 없음 — 모델 ID 확인)" : r.status === 404 ? " (모델 ID 또는 Base URL 확인)" : r.status === 429 ? " (호출 한도 초과)" : r.status === 402 ? " (크레딧 부족)" : "";
    throw new Error(`AI 게이트웨이 오류 ${r.status}${hint}`);
  }
  let j; try { j = JSON.parse(raw); } catch (e) { throw new Error("AI 게이트웨이 응답을 읽지 못했어요"); }
  const choice = (j && j.choices && j.choices[0]) || {};
  const content = choice.message && choice.message.content;
  const text = Array.isArray(content) ? content.map(c => (c && (c.text || (c.type === "text" && c.content))) || "").join("") : String(content || "");
  const u = j.usage || {};
  return {text, finish: choice.finish_reason || "", credits: (j.billing && j.billing.deducted_credit) || j.credits || 0,
    tokens: {in: u.prompt_tokens || u.input_tokens || 0, out: u.completion_tokens || u.output_tokens || 0}};
}

function tryParse(t) {
  try { return JSON.parse(t); } catch (e) {}
  // common model slips: trailing commas, smart quotes around keys
  const fixed = t.replace(/,\s*([}\]])/g, "$1").replace(/[“”]([A-Za-z_]+)[“”]\s*:/g, '"$1":');
  try { return JSON.parse(fixed); } catch (e) {}
  return undefined;
}
function parseJSON(text) {
  const t = String(text || "").replace(/```(?:json)?/gi, "").trim();
  const end = t.lastIndexOf("}");
  if (end < 0) throw new Error("no json");
  // try from each "{" (handles extra text or reasoning before the JSON)
  let from = t.indexOf("{"), tries = 0;
  while (from >= 0 && from < end && tries < 30) {
    const v = tryParse(t.slice(from, end + 1));
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
    from = t.indexOf("{", from + 1); tries++;
  }
  throw new Error("bad json");
}

/* Ask for JSON; retry once if the model returned something that is not valid JSON. */
async function askJSON(opts) {
  let credits = 0, last = null; const tokens = {in: 0, out: 0}; const started = Date.now();
  for (let i = 0; i < 3; i++) {
    if (i > 0 && Date.now() - started > 25000) break;   // stay inside Vercel's 60s limit
    let o = opts;
    if (last && last.finish === "length") o = {...opts, maxTokens: (opts.maxTokens || 1500) * 3};      // answer was cut off → allow more
    else if (last) o = {...opts, user: opts.user + "\n\n[중요] 앞선 응답이 올바른 JSON이 아니었어요. 설명이나 코드블록 없이 { 로 시작해서 } 로 끝나는 JSON 객체 하나만 출력하세요."};
    const res = await chat({json: true, ...o});
    credits += Number(res.credits) || 0; tokens.in += res.tokens.in; tokens.out += res.tokens.out;
    try { const out = parseJSON(res.text); out._credits = credits; out._tokens = tokens; return out; }
    catch (e) {
      last = res;
      // visible in Vercel → Logs, so the cause can be checked
      console.error(JSON.stringify({jsonError: true, attempt: i + 1, finish: res.finish, length: res.text.length, head: res.text.slice(0, 200), tail: res.text.slice(-200)}));
    }
  }
  throw new Error("AI 응답 형식이 올바르지 않아요" + (last && last.finish === "length" ? " (응답이 너무 길어 잘렸어요)" : ""));
}

/* ---------- small helpers ---------- */
const norm = s => String(s || "").replace(/\s+/g, " ").trim();
const short = (s, n) => { s = norm(s); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const arr = (x, n) => (Array.isArray(x) ? x : []).map(v => typeof v === "string" ? norm(v) : v).filter(Boolean).slice(0, n);
const numbersIn = s => (String(s).match(/\d+(?:[.,]\d+)?/g) || []).map(x => x.replace(",", "."));
function transcriptText(transcript) {
  return (transcript || []).map(m => m.role === "ai"
    ? `AI 질문 [${m.tag || ""}]: ${norm(m.text)}`
    : `사용자 답변: ${m.unknown ? "(모르겠어요)" : norm(m.text)}`).join("\n");
}
function userText(transcript, manual) {
  return (transcript || []).filter(m => m.role === "me" && !m.unknown).map(m => m.text).join(" ")
    + " " + (manual ? [manual.topic, manual.role, manual.result].join(" ") : "");
}

const SYSTEM = `너는 'My Story' 서비스의 AI야. 대학원생과 연구 경험자가 기업 R&D 직무에 지원할 때, 연구 경험에서 '본인이 직접 한 일'을 찾아 자기소개서 소재로 정리하도록 돕는다.
반드시 지킬 규칙:
1. 연구팀·논문 전체의 성과를 지원자 개인의 성과로 표현하지 않는다.
2. 사용자가 말하지 않은 수치, 성과, 사업적 효과를 절대 만들어내지 않는다. 모르면 비워 두고 '확인 필요'로 남긴다.
3. 출력은 한국어로 쓴다. 기술 용어, 모델명, 논문 제목은 원문을 유지해도 된다.
4. 요청한 JSON 객체 하나만 출력한다. 마크다운, 코드블록, 설명 문장은 쓰지 않는다.`;

module.exports = {PROVIDER, BASE, KEY, MODEL, MODEL_FAST, EFFORT, ACCESS_CODE, resolveModel, listModels, chat, askJSON, norm, short, arr, numbersIn, transcriptText, userText, SYSTEM};
