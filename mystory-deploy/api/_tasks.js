/* The 7 AI tasks used by the My Story frontend.
   Each returns exactly the JSON shape the frontend's MockAI returns (see index.html).
   The server double-checks what the model says, so the app never shows an invented quote,
   an invented paper excerpt, or a number the user did not give. */

const {askJSON, norm, short, arr, numbersIn, transcriptText, userText, SYSTEM} = require("./_lib");

/* ctx = {profile:{degree, major, field, interest}, lang:"ko"|"en"} from the frontend */
function sys(ctx) {
  ctx = ctx || {};
  let s = SYSTEM;
  if (ctx.lang === "en") s += "\n5. 사용자에게 보이는 모든 텍스트(질문, 문장, 이유, 요약, 태그, 제목, 역량 이름)는 영어로 쓴다. JSON 키와 지정된 고정 값(role 같은 key, strong/weak/none, 높음/보통/보완 필요 같은 level)은 그대로 둔다. 채용공고·논문에서 복사하는 quote/excerpt는 원문 그대로 둔다.";
  const p = ctx.profile;
  if (p && typeof p === "object") s += `\n지원자 배경(참고용이며 성과의 근거가 아님): 학위 과정 ${short(p.degree, 20) || "-"}, 전공 ${short(p.major, 40) || "-"}, 연구 분야 ${short(p.field, 80) || "-"}, 관심 직무 ${short(p.interest, 60) || "-"}. 질문의 수준과 용어를 이 배경에 맞춘다.`;
  return s;
}
const T = (ctx, ko, en) => (ctx && ctx.lang === "en") ? en : ko;

const MAX_QUESTIONS = 7;
const KEYS = ["role", "decision", "verify", "job", "setback", "collab", "result"];
const KEY_TAG = {role:"개인 역할", decision:"판단 기준", verify:"실험·검증", job:"직무 연결", setback:"어려움·실패", collab:"협업", result:"결과"};
const LEVELS = ["높음", "보통", "보완 필요"];
const CRITS = ["relevance", "contribution", "evidence", "specificity", "differentiation"];

/* 1. JD -> required competencies
   Small models often paraphrase the quote or fail on JSON, so the server
   (a) maps each quote back to the closest real posting line and
   (b) falls back to the posting's own bullet lines when the model gives nothing usable. */
const NOT_SKILL = /(급여|연봉|근무지|근무\s*시간|근무\s*형태|고용\s*형태|수습|접수|제출\s*서류|전형|채용\s*절차|면접|병역|전문연구요원|허위|복리|후생|지원\s*방법|마감|salary|location|benefit|how to apply|deadline)/i;
const DEGREE_ONLY = /^(?=.*(학위|졸업|석사|박사|degree))(?!.*(경험|역량|능력|experience|skill)).*$/i;
function jdLines(jd) {
  return String(jd || "").split(/\n|•|▪|■|·(?=\s)|;/).map(x => x.replace(/^[\s\-*•▪■\d.)\]]+/, "").trim())
    .filter(x => x.length >= 6 && x.length <= 180 && !/^\[.*\]$/.test(x) && !/^[^\s]{1,12}[:：]?$/.test(x) && !NOT_SKILL.test(x));
}
const toks = t => (String(t || "").toLowerCase().match(/[a-z][a-z0-9.+#-]+|[가-힣]{2,}/g) || []);
function closestLine(text, lines) {
  const want = new Set(toks(text)); let best = null, bs = 0;
  for (const l of lines) { const sc = toks(l).filter(w => want.has(w)).length; if (sc > bs) { bs = sc; best = l; } }
  return bs >= 2 ? best : null;
}
function shortName(line) {
  const w = norm(line).replace(/\(.*?\)/g, "").split(/[,，]/)[0].split(" ");
  if (w.length > 4) return w.slice(0, 4).join(" ").replace(/(및|와|과|의)$/, "").trim();
  const t = norm(line).replace(/\(.*?\)/g, "").replace(/(경험|능력|역량|우대|보유자?|가능자?|이상)\s*$/g, "").trim();
  return short(t.split(/[,，]/)[0], 26);
}
async function extractCompetencies({title, company, jd}, ctx) {
  const lines = jdLines(jd);
  const jdN = norm(jd);
  let out = null;
  try {
    out = await askJSON({fast:true, maxTokens:900, system:sys(ctx), user:
`지원 직무: ${norm(title)}${company ? `\n회사: ${norm(company)}` : ""}
채용공고:
"""
${String(jd || "").slice(0, 6000)}
"""
이 채용공고에서 지원자의 연구·프로젝트 경험으로 보여줄 수 있는 핵심 역량을 3~5개 뽑아 줘.
- 학위·전공 조건, 근무 조건, 급여, 채용 절차, 병역 같은 항목은 역량이 아니니 제외해.
- name: 짧은 역량 이름 (한국어 2~12자 / 영어 2~5단어, 예: "실험 설계", "LLM 응용 개발", "Large-scale training")
- quote: 그 역량의 근거가 되는 채용공고 문장을 한 줄 그대로 복사 (바꾸거나 요약하지 말 것)
JSON 형식: {"competencies":[{"name":"...","quote":"..."}]}`});
  } catch (e) { console.error(JSON.stringify({extractCompetencies: "ai_failed", msg: String(e && e.message)})); }
  const seen = new Set();
  let comps = arr(out && out.competencies, 6).filter(c => c && !NOT_SKILL.test(norm(c.name) + " " + norm(c.quote))).map(c => {
    const name = short(c && c.name, 40);
    let quote = norm(c && c.quote).replace(/^["“]|["”]$/g, "");
    if (!quote || !jdN.includes(quote)) quote = closestLine(quote + " " + name, lines) || "";
    return {name, quote};
  }).filter(c => c.name && !NOT_SKILL.test(c.quote) && !(c.quote && seen.has(c.quote)) && (seen.add(c.quote), true));
  let fallback = false;
  if (comps.length < 2) {
    // the model gave nothing usable → use the posting's own requirement lines
    fallback = true;
    const picked = lines.filter(l => !DEGREE_ONLY.test(l)).slice(0, 5);
    comps = picked.map(l => ({name: shortName(l), quote: l}));
  }
  comps = comps.slice(0, 5).map(c => ({name: c.name, quote: c.quote || T(ctx, "(공고에서 직접 찾지 못했어요 — 확인이 필요해요)", "(Not found word-for-word in the posting — please check)")}));
  if (!comps.length) throw new Error(T(ctx, "역량을 찾지 못했어요. 채용공고의 담당 업무·자격 요건 부분을 붙여넣어 주세요.", "No competencies found. Paste the duties and requirements part of the posting."));
  return {competencies: comps, fallback, _credits: out && out._credits};
}

/* 2. paper / README text -> topic + team-level results with exact excerpts */
async function analyzeSource({kind, name, pages}, ctx) {
  pages = (pages || []).map(p => ({n: p.n, text: String(p.text || "")}));
  const notes = [T(ctx, "자료에 있는 결과는 연구팀의 결과예요. 본인의 역할과 기여는 인터뷰에서 따로 확인합니다.", "Results in the material belong to the research team. Your own role and contribution are checked in the interview.")];
  if (!pages.some(p => p.text.trim())) {
    const topic = kind === "github" ? (String(name).split("/").filter(Boolean).pop() || name) : String(name).replace(/\.(pdf|md|txt)$/i, "");
    return {topic, findings: [], notes: [T(ctx, "자료에서 읽을 수 있는 내용이 없어요. 결과는 인터뷰에서 확인할게요.", "No readable content in the material. Results will be checked in the interview.")].concat(notes)};
  }
  // Send the whole document. The reference list is cut (long, no results).
  // Only very long documents fall back to the first page + the pages most likely to hold results.
  const FULL_LIMIT = 45000, BUDGET = 35000;   // small models read better with less text
  const body = []; let inRefs = false;
  for (const p of pages) {
    if (inRefs) break;
    const m = p.text.match(/\n\s*(references|bibliography|참고\s*문헌)\s*\n/i);
    if (m && p.n > 1) { body.push({n: p.n, text: p.text.slice(0, m.index)}); inRefs = true; }
    else body.push(p);
  }
  const total = body.reduce((x, p) => x + p.text.length, 0);
  let chosen;
  if (total <= FULL_LIMIT) chosen = new Set(body.map(p => p.n));
  else {
    const RESULT_WORDS = /(abstract|contribution|we propose|we introduce|conclusion|result|table|bleu|chrf|comet|ter\b|accuracy|f1|score|improv|outperform|baseline|ablation|evaluation|gpu|dataset|epoch|성능|결과|향상|정확도|기여|제안)/gi;
    const scorePage = p => (p.text.match(RESULT_WORDS) || []).length * 3 + (p.text.match(/\d+\.\d+/g) || []).length;
    chosen = new Set([body[0].n]); let used = body[0].text.length;
    for (const p of body.slice(1).sort((x, y) => scorePage(y) - scorePage(x))) { if (used + p.text.length > BUDGET) continue; chosen.add(p.n); used += p.text.length; }
  }
  const doc = body.filter(p => chosen.has(p.n)).map(p => p.text.trim() ? `[p.${p.n}]\n${p.text}` : "").filter(Boolean).join("\n\n");
  const out = await askJSON({fast:false, maxTokens:2000, system:sys(ctx), user:
`다음은 지원자가 올린 ${kind === "github" ? "공개 저장소 문서(README 등)" : "연구 논문"} "${name}"의 텍스트야${total > FULL_LIMIT ? " (분량이 많아 일부 페이지만 포함)" : ""}. [p.N]은 페이지 번호야. PDF에서 뽑은 텍스트라 줄바꿈·띄어쓰기가 어색할 수 있어.
"""
${doc}
"""
1) topic: 연구 주제 (논문 제목이 있으면 제목, 없으면 한 줄 요약)
2) problem: 이 연구가 해결하려는 문제 한 문장
3) method: 제안하거나 사용한 방법 한 문장
4) experiments: 논문에서 수행한 실험·비교·분석 최대 5개. 각 항목은 짧은 구절 (예: "beam size 1/4/8 비교", "pivot 언어별 ablation"). 인터뷰에서 지원자의 역할을 물을 때 쓰여.
5) findings: 이 연구가 보고한 결과와 기여 최대 5개. 초록(Abstract)·서론의 기여 목록("Our contributions", "We propose/introduce/release")·결과·결론 문장에서 찾아.
   - kind: "result"(수치가 있는 결과) / "claim"(수치 없는 결과 주장) / "contribution"(새 방법·데이터·도구 같은 기여)
   - text: 한 문장 요약 (원문에 없는 수치 금지)
   - page: 페이지 번호 (숫자)
   - excerpt: 근거가 되는 원문 문장을 그대로 복사. 표는 글자가 섞이기 쉬우니 본문 문장을 우선해.
6) facts: 연구 수행의 구체적인 세부 정보 최대 12개. 자기소개서에서 "어떤 조건·도구로 했는지"를 구체적으로 쓰는 데 쓰여.
   - type: "hardware"(GPU·장비·학습 시간), "data"(데이터셋·규모·언어), "model"(모델·구조·크기), "training"(학습 설정·하이퍼파라미터), "metric"(평가 지표·평가 방법), "experiment"(실험·비교·ablation), "tool"(라이브러리·프레임워크) 중 하나
   - text: 짧은 요약 (예: "8×A100 80GB로 학습", "FLORES-200 devtest로 평가", "chrF·COMET 사용")
   - page: 페이지 번호
   - excerpt: 근거가 되는 원문 부분을 그대로 복사
7) contribution: 논문에 저자별 기여를 밝힌 부분(예: "Author Contributions", "Contributions", "저자 기여")이 있으면 그 문장을 원문 그대로 복사하고 페이지 번호를 적어. 없으면 null.
정말로 결과·기여 문장이 없을 때만 findings를 빈 배열로. 이 요약은 연구팀 전체의 내용이며, 지원자 개인의 역할은 추측하지 마.
JSON 형식: {"topic":"...","problem":"...","method":"...","experiments":["..."],"findings":[{"kind":"result","text":"...","page":1,"excerpt":"..."}],"facts":[{"type":"hardware","text":"...","page":1,"excerpt":"..."}],"contribution":{"excerpt":"...","page":1} 또는 null}`});
  // Grounding check, tolerant to PDF text noise (hyphenation, ligatures, spacing, quotes),
  // but strict on numbers: every number in the excerpt must appear on that page.
  const loose = t => String(t || "").normalize("NFKC").toLowerCase().replace(/-\s*\n\s*/g, "").replace(/[\s\-‐‑–—_'"“”‘’`·•|]/g, "");
  const nums = t => (String(t).match(/\d+(?:[.,]\d+)?/g) || []).map(x => x.replace(",", "."));
  const words = t => String(t || "").normalize("NFKC").toLowerCase().match(/[a-z가-힣]{3,}/g) || [];
  function grounded(ex, p) {
    const L = loose(p.text), le = loose(ex);
    if (le.length >= 8 && L.includes(le)) return true;
    const pn = new Set(nums(p.text)), en = nums(ex);
    if (!en.every(n => pn.has(n))) return false;
    const pw = new Set(words(p.text)), ew = words(ex);
    return ew.length >= 3 && ew.filter(w => pw.has(w)).length / ew.length >= (en.length ? 0.8 : 0.9);
  }
  const findings = []; let dropped = 0;
  const KINDS = ["result", "claim", "contribution"];
  for (const f of arr(out.findings, 5)) {
    const ex = norm(f && f.excerpt); if (!ex || ex.length < 8) continue;
    let page = pages.find(p => p.n === Number(f.page) && grounded(ex, p));
    if (!page) page = pages.find(p => grounded(ex, p));
    if (!page) { dropped++; continue; }
    let text = norm(f.text) || ex;
    if (!numbersIn(text).every(n => numbersIn(ex).includes(n))) text = ex;   // summary may not add numbers
    findings.push({kind: KINDS.includes(f.kind) ? f.kind : (numbersIn(ex).length ? "result" : "claim"), text: short(text, 180), page: page.n, excerpt: ex});
  }
  findings.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
  console.log(JSON.stringify({analyzeSource: true, pages: pages.length, chars: total, full: total <= FULL_LIMIT, sentPages: [...chosen].length, proposed: arr(out.findings, 5).length, kept: findings.length, dropped}));
  // author-contribution statement: must exist in the paper (same tolerant check)
  let contribution = null;
  const ce = out.contribution && norm(out.contribution.excerpt);
  if (ce && ce.length >= 15) {
    const cp = pages.find(p => p.n === Number(out.contribution.page) && grounded(ce, p)) || pages.find(p => grounded(ce, p));
    if (cp) contribution = {text: short(ce, 400), page: cp.n};
  }
  const overview = {problem: short(out.problem, 220), method: short(out.method, 220), experiments: arr(out.experiments, 5).map(x => short(x, 90))};
  // research details (hardware, data, model, training, metric, experiment, tool) — same grounding check
  const FACT_TYPES = ["hardware", "data", "model", "training", "metric", "experiment", "tool"];
  const facts = []; let factsDropped = 0;
  for (const f of arr(out.facts, 12)) {
    const ex = norm(f && f.excerpt), tx = norm(f && f.text); if (!ex || ex.length < 6 || !tx) continue;
    const fp = pages.find(p => p.n === Number(f.page) && grounded(ex, p)) || pages.find(p => grounded(ex, p));
    if (!fp) { factsDropped++; continue; }
    // the short text may not contain numbers that are not in the excerpt
    if (!numbersIn(tx).every(n => numbersIn(ex).includes(n))) { factsDropped++; continue; }
    facts.push({id: "F" + (facts.length + 1), type: FACT_TYPES.includes(f.type) ? f.type : "experiment", text: short(tx, 120), page: fp.n, excerpt: short(ex, 400)});
  }
  if (!findings.length) notes.unshift(T(ctx, "자료에서 결과나 기여 문장을 찾지 못했어요. 결과는 인터뷰에서 확인할게요.", "No results or contributions found in the material. Results will be checked in the interview."));
  console.log(JSON.stringify({analyzeFacts: true, facts: facts.length, factsDropped}));
  return {topic: short(out.topic || name, 120), findings, notes, overview, facts, contribution, _credits: out._credits};
}

/* 3. next interview question */
async function nextQuestion({topic, findings, competencies, transcript, extra, overview, contribution, facts}, ctx) {
  transcript = transcript || [];
  const asked = transcript.filter(m => m.role === "ai" && m.key !== "intro" && !String(m.key).startsWith("extra"));
  if (extra) return {done:false, key:"extra" + transcript.length, tag:T(ctx, "추가 내용", "More"), question:T(ctx, "더 이야기하고 싶은 경험이나 바로잡고 싶은 내용이 있다면 자유롭게 적어 주세요.", "Is there anything else you want to add or correct? Feel free to write it here.")};
  if (asked.length >= MAX_QUESTIONS) return {done:true, key:"done", tag:T(ctx, "정리", "Wrap-up"), question:T(ctx, "충분히 들었어요. 답변 요약을 확인하고 경험 카드를 만들어 보세요.", "Thank you, that is enough. Check the answer summary and create your experience card.")};
  const askedKeys = [...new Set(asked.map(m => String(m.key).replace(/_f$/, "")))];
  const left = KEYS.filter(k => !askedKeys.includes(k));
  const lastAI = [...transcript].reverse().find(m => m.role === "ai");
  const lastMe = transcript[transcript.length - 1];
  const out = await askJSON({fast:true, maxTokens:500, temperature:0.5, system:sys(ctx), user:
`너는 지원자의 연구 경험을 인터뷰하는 중이야. 질문은 한 번에 하나만 해.
연구 주제: ${norm(topic)}
자료에 있는 연구팀 결과: ${(findings || []).map(f => f.text).join(" / ") || "없음"}
${overview && overview.method ? `연구 방법: ${short(overview.method, 200)}\n` : ""}${overview && overview.experiments && overview.experiments.length ? `논문의 실험: ${overview.experiments.map(x => short(x, 80)).join(" / ")}\n` : ""}${contribution ? `논문의 저자 기여 문구: "${short(contribution.text, 300)}"\n` : ""}${facts && facts.length ? `논문의 세부 정보: ${facts.map(f => `[${f.type}] ${short(f.text, 70)}`).join(" / ")}\n` : ""}
지원 직무의 요구 역량: ${(competencies || []).join(", ") || "없음"}
지금까지의 대화:
${transcriptText(transcript) || "(아직 없음)"}

아직 다루지 않은 주제: ${left.map(k => `${k}(${KEY_TAG[k]})`).join(", ") || "없음"}
규칙:
- 직전 답변이 너무 짧거나 모호하면(그리고 "모르겠어요"가 아니면) 같은 주제로 구체화 질문을 한 번 해. 이때 key는 "followup".
- 아니면 아직 다루지 않은 주제 중 하나를 골라 질문해. key는 그 주제 영어 키.
- 자료의 결과를 물을 때는 "그 결과에서 본인이 직접 설계·측정·검증한 것"을 물어. 성과를 가정하는 유도 질문은 하지 마.
- 논문의 실험 목록이 있으면 일반적인 질문 대신 특정 실험을 짚어서 그 실험에서 본인이 한 일을 물어. 저자 기여 문구가 있으면 그 내용이 맞는지, 구체적으로 무엇을 했는지 확인하는 질문을 해.
- 논문의 세부 정보(GPU, 데이터, 모델, 학습 설정, 평가 지표)를 활용해 "논문에는 ~라고 되어 있는데, 이 설정을 직접 정하거나 실행하셨나요?"처럼 구체적으로 물어. 지원자가 했다고 가정하지 마.
- 사용자가 이미 한 말을 짧게 인용하면 좋아. 질문은 2문장 이내, 존댓말.
JSON 형식: {"key":"role|decision|verify|job|setback|collab|result|followup","tag":"짧은 주제 태그","question":"..."}`});
  let key = String(out.key || "");
  if (key === "followup") {
    const base = lastAI && lastAI.key ? String(lastAI.key).replace(/_f$/, "") : "role";
    if (lastAI && String(lastAI.key).endsWith("_f")) key = left[0] || base; // no double follow-ups
    else key = base + "_f";
  }
  if (!KEYS.includes(key.replace(/_f$/, ""))) key = left[0] || "q" + asked.length;
  const question = norm(out.question);
  if (!question) throw new Error(T(ctx, "질문을 만들지 못했어요", "Could not create a question"));
  return {done:false, key, tag: short(out.tag || KEY_TAG[key.replace(/_f$/, "")] || "인터뷰", 16), question, _credits: out._credits};
}

/* 4. interview summary */
async function summarizeInterview({transcript, findings}, ctx) {
  const out = await askJSON({fast:true, maxTokens:900, system:sys(ctx), user:
`인터뷰 대화:
${transcriptText(transcript)}
자료의 연구팀 결과(참고용, 개인 성과 아님): ${(findings || []).map(f => f.text).join(" / ") || "없음"}

사용자의 답변만 근거로 정리해 줘. 각 항목은 짧은 문장.
- actions: 본인이 직접 한 행동 (최대 6개)
- criteria: 방법·조건을 정한 판단 기준 (최대 3개)
- extra: 어려움, 협업, 결과 등 추가 정리 (최대 5개)
- open: 아직 확인되지 않은 것 (사용자가 "모르겠어요"라고 한 주제, 본인 기여의 결과 수치가 없는 경우 등)
JSON 형식: {"actions":[],"criteria":[],"extra":[],"open":[]}`});
  return {actions: arr(out.actions, 6), criteria: arr(out.criteria, 3), extra: arr(out.extra, 5), open: arr(out.open, 6), _credits: out._credits};
}

/* 5. STAR card. Labels are decided by the server, not the model. */
async function buildStarCard({topic, sourceName, sourceKind, findings, transcript, manual, facts, overview}, ctx) {
  facts = (facts || []).filter(f => f && !f.excluded && f.id);
  const out = await askJSON({fast:false, maxTokens:1800, system:sys(ctx), user:
`연구 주제: ${norm(topic)}
${overview && overview.method ? `연구 방법(논문): ${short(overview.method, 200)}\n` : ""}${facts.length ? `논문의 세부 정보 (연구팀 전체의 정보이며, 근거 ID로 참조):\n${facts.map(f => `- ${f.id} [${f.type}] ${f.text}`).join("\n")}\n` : ""}
${manual ? `사용자가 직접 입력한 내용: 역할 "${norm(manual.role)}" / 결과 "${norm(manual.result)}"\n` : ""}인터뷰 대화:
${transcriptText(transcript)}

사용자 답변을 근거로 STAR 경험 카드를 만들어 줘. 문장은 1인칭 "~했습니다" 체, 한 문장에 하나의 내용.
- title: 카드 제목 (한국어 25자 / 영어 8단어 이내, 본인 행동 중심)
- task: 본인이 맡은 과제 1문장
- action: 본인이 직접 한 행동 2~6문장
- result: 본인 작업으로 달라진 점 0~2문장 (사용자가 말한 것만. 없으면 빈 배열)
- gaps: 자기소개서에 쓰려면 더 확인해야 할 것
각 문장에는 근거가 된 질문 태그를 from에 적어 줘.
논문 세부 정보 사용 규칙:
- 사용자가 직접 했다고 말한 행동에만, 그 행동의 조건·도구·데이터를 구체화하는 용도로 논문 세부 정보를 덧붙여. (예: 사용자 "평가를 맡았다" + F3 "FLORES-200, chrF·COMET" → "FLORES-200 devtest에서 chrF와 COMET으로 평가를 수행했습니다.")
- 사용자가 했다고 말하지 않은 실험·설정을 사용자의 행동으로 쓰지 마. 대신 gaps에 "논문의 ~에서 본인 역할 확인 필요"로 남겨.
- 덧붙인 세부 정보의 ID를 facts 배열에 적어.
- 수치는 사용자가 말한 것이나 참조한 세부 정보에 있는 것만 써. 연구팀 결과 수치를 본인 성과로 쓰지 마.
JSON 형식: {"title":"...","task":[{"text":"...","from":"개인 역할","facts":[]}],"action":[{"text":"...","from":"...","facts":["F1"]}],"result":[{"text":"...","from":"...","facts":[]}],"gaps":["..."]}`});
  const said = userText(transcript, manual);
  const saidNums = new Set(numbersIn(said));
  const factById = Object.fromEntries(facts.map(f => [f.id, f]));
  let dropped = 0;
  // Numbers allowed: what the user said + numbers in the paper details this sentence cites.
  // Result sentences (personal outcomes) may only use numbers the user said.
  const mk = (list, part) => arr(list, 6).map(x => typeof x === "string" ? {text: x} : x).filter(x => x && norm(x.text)).map(x => {
    const used = (Array.isArray(x.facts) ? x.facts : []).map(id => factById[id]).filter(Boolean);
    const allowed = new Set([...saidNums, ...(part === "R" ? [] : used.flatMap(f => numbersIn(f.excerpt + " " + f.text)))]);
    if (!numbersIn(x.text).every(n => allowed.has(n))) { dropped++; return null; }
    const ref = {type: "answer", tag: short(x.from || T(ctx, "AI 인터뷰", "AI interview"), 16)};
    if (used.length) ref.paper = used.map(f => ({id: f.id, page: f.page, text: f.text, excerpt: f.excerpt}));
    return {text: norm(x.text), label: "unverified", ref};
  }).filter(Boolean);
  const S = sourceKind === "pdf"
    ? [{text: T(ctx, `${short(topic, 80)} 연구 (${sourceName})`, `Research: ${short(topic, 80)} (${sourceName})`), label: "source", ref: {type: "source", page: 1, excerpt: topic}}]
    : [{text: T(ctx, `${short(topic, 80)} 연구`, `Research: ${short(topic, 80)}`), label: "unverified", ref: {type: "answer", tag: T(ctx, "직접 입력", "Manual entry")}}];
  const R = (findings || []).filter(f => !f.excluded).map(f => ({text: f.text, label: "source", team: true, ref: {type: "source", page: f.page, excerpt: f.excerpt}}))
    .concat(mk(out.result, "R").slice(0, 2));
  const taskS = mk(out.task, "T").slice(0, 1), A = mk(out.action, "A");
  const gaps = arr(out.gaps, 5);
  if (dropped) gaps.push(T(ctx, "근거가 확인되지 않은 수치가 들어간 문장은 제외했어요", "Sentences with numbers you did not mention were removed"));
  if (!A.length) gaps.push(T(ctx, "본인의 구체적인 행동이 아직 없어요", "No concrete personal actions yet"));
  return {title: short(out.title || topic, 100), S, T: taskS, A, R, gaps, _credits: out._credits};
}

/* 6. competency <-> personal action matching */
async function mapCompetencies({competencies, cards}, ctx) {
  const sentList = (cards || []).flatMap(c => (c.sentences || []).filter(s => s.part !== "S").map(s =>
    `- sentId:${s.id} | cardId:${c.id} | ${s.part} | ${s.team ? "연구팀 결과" : s.label === "user" ? "사용자 확인" : s.label === "source" ? "논문 근거" : "확인 필요"}${s.ref && s.ref.tag ? ` | 질문: ${short(s.ref.tag, 30)}` : ""} | ${norm(s.text)}`)).join("\n");
  const out = await askJSON({fast:false, maxTokens:1400, system:sys(ctx), user:
`채용공고 요구 역량:
${(competencies || []).map(c => `- compId:${c.id} | ${c.name} | 공고 문구: "${norm(c.quote)}"`).join("\n")}
지원자 경험 카드의 문장:
${sentList}

각 역량마다, 그 역량을 가장 잘 보여주는 '본인 행동' 문장 하나를 골라 연결해 줘.
- strength: "strong"(직접 보여줌) / "weak"(관련은 있지만 부족) / "none"(맞는 문장 없음)
- 연구팀 결과 문장은 개인 역량의 근거가 될 수 없으니 strong으로 연결하지 마.
- "질문:"은 그 문장이 어떤 역량에 대한 인터뷰 질문의 답에서 나왔는지 알려 줘. 같은 역량 질문에서 나온 본인 행동을 우선해서 연결해.
- rationale: 판단 이유 한 문장 (80자 이내, 공고 문구와 본인 행동을 함께 언급)
- none이면 sentId와 cardId는 null.
JSON 형식: {"links":[{"compId":"...","cardId":"...","sentId":"...","strength":"strong","rationale":"..."}]}`});
  const sents = {}; for (const c of cards || []) for (const s of c.sentences || []) sents[s.id] = {card: c.id, s};
  const links = (competencies || []).map(c => {
    const l = (Array.isArray(out.links) ? out.links : []).find(x => x && x.compId === c.id) || {};
    const hit = l.sentId && sents[l.sentId];
    if (!hit || hit.s.part === "S" || !["strong", "weak"].includes(l.strength)) {
      return {compId: c.id, cardId: null, sentId: null, strength: "none", rationale: norm(l.rationale) || T(ctx, "이 역량을 보여주는 본인 행동을 찾지 못했어요. 인터뷰에서 보완하거나 다른 경험을 추가해 보세요.", "No personal action shows this competency yet. Add it in the interview or add another experience.")};
    }
    let strength = l.strength;
    if (hit.s.team && strength === "strong") strength = "weak";
    return {compId: c.id, cardId: hit.card, sentId: l.sentId, strength, rationale: norm(l.rationale) + (hit.s.label === "unverified" ? T(ctx, " 단, 이 문장은 아직 사용자 확인 전이에요.", " Note: you have not confirmed this sentence yet.") : "")};
  });
  return {links, _credits: out._credits};
}

/* 7. story ranking with explained criteria */
async function rankStories({cards, links}, ctx) {
  const desc = (cards || []).map(c => `### cardId:${c.id} | ${norm(c.title)}
${(c.sentences || []).map(s => `- [${s.part}][${s.team ? "연구팀 결과" : s.label === "user" ? "사용자 확인" : s.label === "source" ? "논문 근거" : "확인 필요"}] ${norm(s.text)}`).join("\n")}
연결된 역량: ${(links || []).filter(l => l.cardId === c.id).map(l => `${l.strength}`).join(", ") || "없음"}
보완 항목: ${(c.gaps || []).join(" / ") || "없음"}`).join("\n\n");
  const out = await askJSON({fast:false, maxTokens:1600, system:sys(ctx), user:
`다음 경험 카드들을 자기소개서 소재로 비교해 줘.
${desc}

각 카드를 다섯 기준으로 평가해. level은 "높음" / "보통" / "보완 필요" 중 하나, reason은 짧은 한 문장(50자 이내).
- relevance(직무 관련성), contribution(개인 기여: 사용자 확인된 본인 행동이 있는지), evidence(근거: 팀 결과는 논문, 개인 행동은 답변에 연결되는지), specificity(구체성), differentiation(차별성: 판단 과정이 드러나는지)
- 확인되지 않은 사업적 성과를 성과로 평가하지 마.
- summary: 카드 전체에 대한 한 문장 평가 (60자 이내)
JSON 형식: {"ranking":[{"cardId":"...","summary":"...","criteria":{"relevance":{"level":"높음","reason":"..."},"contribution":{...},"evidence":{...},"specificity":{...},"differentiation":{...}}}]}`});
  const pts = {"높음": 2, "보통": 1, "보완 필요": 0};
  const ranking = (cards || []).map(c => {
    const r = (Array.isArray(out.ranking) ? out.ranking : []).find(x => x && x.cardId === c.id) || {};
    const criteria = {};
    for (const k of CRITS) {
      const v = (r.criteria || {})[k] || {};
      criteria[k] = {level: LEVELS.includes(v.level) ? v.level : "보통", reason: norm(v.reason) || T(ctx, "평가 정보를 받지 못했어요.", "No evaluation received.")};
    }
    const score = CRITS.reduce((x, k) => x + pts[criteria[k].level], 0);
    return {cardId: c.id, score, criteria, summary: norm(r.summary) || T(ctx, "평가 요약을 받지 못했어요.", "No summary received.")};
  }).sort((a, b) => b.score - a.score);
  return {ranking, _credits: out._credits};
}

/* 8. report: cover-letter paragraph draft + likely interview questions for one story */
async function draftStory({jobTitle, company, card, links}, ctx) {
  const sents = (card && card.sentences || []).filter(x => x && x.text);
  const PART = {S: "상황", T: "과제", A: "행동", R: "결과"};
  const lab = x => x.team ? "연구팀 결과" : x.label === "user" ? "사용자 확인" : x.label === "source" ? "논문 근거" : "확인 필요";
  const en = ctx && ctx.lang === "en";
  const out = await askJSON({fast:false, maxTokens:1600, system:sys(ctx), user:
`지원 직무: ${norm(jobTitle)}${company ? ` (${norm(company)})` : ""}
경험 카드 "${norm(card && card.title)}"의 문장:
${sents.map(x => `- [${PART[x.part] || x.part}][${lab(x)}] ${norm(x.text)}${(x.paper || []).length ? ` (논문 세부: ${x.paper.map(f => norm(f.text)).join("; ")})` : ""}`).join("\n")}
이 경험과 연결된 직무 역량:
${(links || []).map(l => `- ${norm(l.comp)}: 공고 "${short(l.quote, 120)}" ↔ "${short(l.sentence, 160)}"`).join("\n") || "- 없음"}

이 경험으로 자기소개서와 면접을 준비하도록 도와줘.
- hook: 이 이야기의 핵심을 한 문장으로 (${en ? "25 words 이내" : "60자 이내"})
- paragraph: 자기소개서 문단 초안. 1인칭, ${en ? "120~170 words, English" : "500~700자, 한국어 '~했습니다' 체"}. 흐름: 상황 → 내가 맡은 과제 → 내가 한 구체적인 행동(판단 기준 포함) → 결과 → 지원 직무 역량과의 연결.
  · '사용자 확인' 문장을 중심으로 쓰고, '확인 필요' 문장은 꼭 필요할 때만 써.
  · '연구팀 결과'는 반드시 팀의 결과로 표현해 (예: "팀은 ~를 달성했고, 그 과정에서 저는 ~"). 내 성과로 쓰지 마.
  · 위 문장에 없는 수치·성과·사실을 새로 만들지 마.
- questions: 면접관이 이 이야기에 대해 물을 만한 질문 3개. 각 항목 {q: 질문, tip: 답변 준비 포인트 한 문장}. 개인 기여, 판단 이유, 실패·한계를 확인하는 질문을 포함해.
JSON 형식: {"hook":"...","paragraph":"...","questions":[{"q":"...","tip":"..."}]}`});
  // number check: the draft may only use numbers that appear in the card (sentences + cited paper details)
  const allowed = new Set(numbersIn(sents.map(x => x.text + " " + (x.paper || []).map(f => f.text + " " + (f.excerpt || "")).join(" ")).join(" ")));
  let dropped = 0;
  const parts = String(out.paragraph || "").split(/(?<=[.!?。])\s+/).filter(Boolean);
  const kept = parts.filter(p => { const ok = numbersIn(p).every(n => allowed.has(n)); if (!ok) dropped++; return ok; });
  const hookOk = numbersIn(out.hook || "").every(n => allowed.has(n));
  return {
    hook: hookOk ? short(out.hook, 200) : "",
    paragraph: kept.join(" ").trim(),
    questions: arr(out.questions, 3).map(q => typeof q === "string" ? {q, tip: ""} : {q: norm(q.q), tip: norm(q.tip)}).filter(q => q.q),
    dropped,
    _credits: out._credits
  };
}

/* ===== Performance-focused interview (one question per required competency) ===== */
const ME = /(제가|저는|저도|제\s|직접|담당|맡아|맡았|맡은|\bI\b|\bmy\b|\bmyself\b)/i;
const DID = /(구현했|작성했|설계했|개발했|분석했|만들었|진행했|정리했|측정했|제안했|수행했|구축했|검증했)/;
const TEAM = /(팀에서|팀이|팀은|우리\s*팀|연구팀|저희|공동으로|함께)/;
// personal work = says "I/직접/맡은" or a done-verb without a team subject
const HAS_OWN = t => { t = String(t); return ME.test(t) || (DID.test(t) && !TEAM.test(t)); };
const CHANGE = /(→|->|[\d.,]+\S*\s*에서\s*[\d.,]+|부터|향상|개선|감소|줄|늘|단축|증가|높아|낮아|올랐|절감|빨라|배\b|%|퍼센트|improv|reduc|increas|faster|from\s+[\d.]+)/i;
const hasMetric = t => /\d/.test(t) && CHANGE.test(t);
function sentencesOf(t) { return String(t || "").replace(/\s+/g, " ").split(/(?<=[.!?。])\s+/).map(x => x.trim()).filter(x => x.length > 4); }
function metricFrom(answers) {
  let best = null, bs = 0;
  // look at clauses, so the metric is "비교 시간이 2일에서 반나절로 줄었습니다", not the whole sentence
  const clauses = answers.flatMap(sentencesOf).flatMap(x => x.split(/,\s+|(?<=고)\s+(?=[^\s]+\s)|(?<=며)\s+/)).map(x => x.replace(/^(그 결과|결과적으로|그래서|덕분에)\s*/, "").trim());
  for (const s of clauses) {
    if (!/\d/.test(s)) continue;
    const sc = (CHANGE.test(s) ? 3 : 0) + (/(%|배|ms|초|분|시간|일|장|건|개|명|점|gb|tb)/i.test(s) ? 1 : 0);
    if (sc > bs) { bs = sc; best = s; }
  }
  return bs >= 3 ? short(best, 90) : "";
}
function actionFrom(answers, comp) {
  const kws = toks((comp && comp.name) + " " + (comp && comp.quote));
  const all = answers.flatMap(sentencesOf).filter(s => !/(아닙니다|않았|않습니다|아니었|못했)/.test(s));
  if (!all.length) return "";
  const sc = s => (HAS_OWN(s) ? 2 : 0) + toks(s).filter(w => kws.includes(w)).length;
  return short([...all].sort((a, b) => sc(b) - sc(a))[0], 140);
}
function levelOf(answers, metric) {
  const said = answers.join(" ").trim();
  if (said.length < 8) return "none";
  const own = HAS_OWN(said);
  if (own && metric) return "strong";
  if (own) return "partial";
  return "weak";
}

async function planQuestion({comp, jobTitle, topic, facts, recent}, ctx) {
  comp = comp || {}; facts = (facts || []).slice(0, 6);
  const quoteOk = comp.quote && !/^\(/.test(comp.quote);
  const fallback = quoteOk
    ? T(ctx, `공고에서 "${short(comp.quote, 60)}"을(를) 요구해요. 이와 관련해 연구에서 직접 한 일과, 그 결과 무엇이 얼마나 달라졌는지 알려 주세요.`,
        `The posting asks for "${short(comp.quote, 60)}". What did you do yourself in your research that shows this, and what changed as a result (with numbers if you can)?`)
    : T(ctx, `"${comp.name}" 역량을 보여줄 수 있는 경험이 있나요? 직접 한 일과 그 결과를 수치와 함께 알려 주세요.`,
        `Do you have an experience that shows "${comp.name}"? Tell me what you did yourself and the result, with numbers if you can.`);
  let out = null;
  try {
    out = await askJSON({fast:true, maxTokens:400, system:sys(ctx), user:
`지원 직무: ${norm(jobTitle) || "-"}
지금 확인할 요구 역량: ${norm(comp.name)}${quoteOk ? ` (공고 문구: "${short(comp.quote, 160)}")` : ""}
지원자의 연구: ${norm(topic) || "아직 모름"}
${facts.length ? `논문의 세부 정보(연구팀 전체 정보): ${facts.map(f => short(f.text, 70)).join(" / ")}\n` : ""}${(recent || []).length ? `지원자가 앞서 한 말: ${(recent || []).map(x => short(x, 120)).join(" / ")}\n` : ""}
이 역량과 관련해 지원자가 '직접 한 일'과 '그 결과(가능하면 수치)'를 끌어내는 인터뷰 질문 1개를 만들어.
- 공고 문구나 논문 세부 정보를 짚어서 구체적으로 물어. 지원자가 이미 했다고 가정하지 마.
- 2문장 이내, 존댓말, 130자 이내. 새로운 수치를 만들지 마.
JSON 형식: {"question":"..."}`});
  } catch (e) { return {question: fallback, fallback: true}; }
  const q = norm(out && out.question);
  const allowed = new Set(numbersIn([comp.name, comp.quote, topic, ...facts.map(f => f.text), ...(recent || [])].join(" ")));
  const ok = q.length >= 12 && q.length <= 220 && numbersIn(q).every(n => allowed.has(n)) && (ctx && ctx.lang === "en" ? true : /[가-힣]/.test(q));
  return ok ? {question: q, _credits: out._credits} : {question: fallback, fallback: true};
}

async function matchRow({comp, answers, context, facts, topic}, ctx) {
  comp = comp || {};
  answers = (answers || []).map(norm).filter(Boolean);
  facts = (facts || []).filter(f => f && f.id).slice(0, 10);
  const ruleMetric = metricFrom(answers);
  const base = {sentence: actionFrom(answers, comp), metric: ruleMetric, level: levelOf(answers, ruleMetric), facts: []};
  const reasonFor = lv => lv === "strong" ? T(ctx, `공고의 "${short(comp.quote || comp.name, 40)}" 요구를 본인 행동과 정량 성과로 직접 보여줘요.`, `Shows "${short(comp.quote || comp.name, 40)}" with your own action and a measurable result.`)
    : lv === "partial" ? T(ctx, "본인 행동은 있지만 정량 성과가 없어요. 수치를 더하면 강한 근거가 돼요.", "Your action is there, but no measurable result yet. Adding a number makes it strong.")
    : lv === "weak" ? T(ctx, "관련 내용은 있지만 본인이 직접 한 일이 분명하지 않아요.", "Related, but it is not clear what you did yourself.")
    : T(ctx, "아직 이 역량을 보여주는 답변이 없어요.", "No answer shows this competency yet.");
  if (base.level === "none") return {...base, sentence: "", reason: reasonFor("none")};
  let out = null;
  try {
    out = await askJSON({fast:false, maxTokens:700, system:sys(ctx), user:
`요구 역량: ${norm(comp.name)}
공고 문구: "${short(comp.quote, 200)}"
지원자의 연구: ${norm(topic) || "-"}${context ? `\n지원자 소개: ${short(context, 200)}` : ""}
이 역량에 대한 지원자의 인터뷰 답변:
${answers.map(a => "- " + a).join("\n")}
${facts.length ? `논문 세부 정보(연구팀 전체의 정보, ID로 참조):\n${facts.map(f => `- ${f.id} ${short(f.text, 90)}`).join("\n")}\n` : ""}
이 역량의 근거를 자기소개서용으로 정리해 줘.
- sentence: 본인 행동을 1인칭 "~했습니다" 체 한 문장으로 (${ctx && ctx.lang === "en" ? "English, under 30 words" : "100자 이내"}). 답변에 있는 내용만 쓰고, 공고 문구의 표현과 연결되게 써.
  논문 세부 정보는 사용자가 그 작업을 했다고 말한 경우에만 조건(데이터·도구·지표)으로 덧붙이고, 그 ID를 facts에 적어.
- metric: 사용자가 답변에서 직접 말한 정량 성과(숫자가 들어간 짧은 구절, 예: "오탐 41건→23건"). 없으면 "".
- level: "strong"(본인 행동 + 정량 성과) / "partial"(본인 행동은 있지만 수치 없음) / "weak"(본인 역할이 불분명)
- reason: 공고 문구와 본인 행동을 함께 언급한 판단 이유 한 문장 (70자 이내)
연구팀 전체의 결과를 본인 성과로 쓰지 말고, 답변에 없는 수치를 만들지 마.
JSON 형식: {"sentence":"...","metric":"...","level":"strong","reason":"...","facts":[]}`});
  } catch (e) {
    console.error(JSON.stringify({matchRow: "ai_failed", msg: String(e && e.message)}));
    return {...base, reason: reasonFor(base.level), fallback: true};
  }
  const said = answers.join(" ") + " " + (context || "");
  const saidNums = new Set(numbersIn(said));
  const byId = Object.fromEntries(facts.map(f => [f.id, f]));
  const used = (Array.isArray(out.facts) ? out.facts : []).map(id => byId[id]).filter(Boolean);
  const okNums = (t, extra) => numbersIn(t).every(n => saidNums.has(n) || (extra || []).some(f => numbersIn(f.text + " " + (f.excerpt || "")).includes(n)));
  let sentence = norm(out.sentence), checked = 0;
  if (!sentence || sentence.length > 220 || !okNums(sentence, used)) { sentence = base.sentence; checked++; }
  let metric = norm(out.metric);
  if (!metric || !/\d/.test(metric) || metric.length > 90 || !okNums(metric)) metric = ruleMetric;
  // the level is decided by rules; the model can only lower it
  const rule = levelOf(answers, metric);
  const ORDER = ["none", "weak", "partial", "strong"];
  const ml = ORDER.includes(out.level) ? out.level : rule;
  const level = ORDER[Math.min(ORDER.indexOf(rule), Math.max(1, ORDER.indexOf(ml)))];
  let reason = norm(out.reason);
  if (!reason || reason.length > 160 || !okNums(reason, used) || level !== (ORDER.includes(out.level) ? out.level : level)) reason = reasonFor(level);
  // a paper detail is shown as a source only when the sentence actually mentions it
  const sw = new Set(toks(sentence));
  const cited = sentence === base.sentence ? [] : used.filter(f => toks(f.text).some(w => sw.has(w)));
  return {sentence, metric, level, reason, facts: cited.map(f => f.id), checked, _credits: out._credits};
}

module.exports = {extractCompetencies, analyzeSource, nextQuestion, summarizeInterview, buildStarCard, mapCompetencies, rankStories, draftStory, planQuestion, matchRow};
