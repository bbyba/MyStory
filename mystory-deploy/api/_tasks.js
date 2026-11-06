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

/* 1. JD -> required competencies */
async function extractCompetencies({title, company, jd}, ctx) {
  const out = await askJSON({fast:true, maxTokens:800, system:sys(ctx), user:
`지원 직무: ${norm(title)}${company ? `\n회사: ${norm(company)}` : ""}
채용공고:
"""
${String(jd || "").slice(0, 6000)}
"""
이 채용공고에서 지원자에게 요구하는 핵심 역량을 3~5개 뽑아 줘.
- name: 짧은 역량 이름 (2~10자, 예: "실험 설계", "평가·분석", "구현 역량", "연구 협업")
- quote: 그 역량의 근거가 되는 채용공고 문구를 원문 그대로 복사 (바꾸거나 요약하지 말 것)
JSON 형식: {"competencies":[{"name":"...","quote":"..."}]}`});
  const jdN = norm(jd);
  const comps = arr(out.competencies, 5).map(c => {
    const name = short(c && c.name, 14);
    let quote = norm(c && c.quote).replace(/^["“]|["”]$/g, "");
    if (!quote || !jdN.includes(quote)) quote = T(ctx, "(공고에서 직접 찾지 못했어요 — 확인이 필요해요)", "(Not found word-for-word in the posting — please check)");
    return {name, quote};
  }).filter(c => c.name);
  if (!comps.length) throw new Error(T(ctx, "역량을 찾지 못했어요", "No competencies found"));
  return {competencies: comps, _credits: out._credits};
}

/* 2. paper / README text -> topic + team-level results with exact excerpts */
async function analyzeSource({kind, name, pages}, ctx) {
  pages = (pages || []).map(p => ({n: p.n, text: String(p.text || "")}));
  const notes = [T(ctx, "자료에 있는 결과는 연구팀의 결과예요. 본인의 역할과 기여는 인터뷰에서 따로 확인합니다.", "Results in the material belong to the research team. Your own role and contribution are checked in the interview.")];
  if (!pages.some(p => p.text.trim())) {
    const topic = kind === "github" ? (String(name).split("/").filter(Boolean).pop() || name) : String(name).replace(/\.(pdf|md|txt)$/i, "");
    return {topic, findings: [], notes: [T(ctx, "자료에서 읽을 수 있는 내용이 없어요. 결과는 인터뷰에서 확인할게요.", "No readable content in the material. Results will be checked in the interview.")].concat(notes)};
  }
  let budget = 14000;
  const doc = pages.map(p => { const t = p.text.slice(0, Math.max(0, budget)); budget -= t.length; return t ? `[p.${p.n}]\n${t}` : ""; }).filter(Boolean).join("\n\n");
  const out = await askJSON({fast:false, maxTokens:1200, system:sys(ctx), user:
`다음은 지원자가 올린 ${kind === "github" ? "공개 저장소 문서(README 등)" : "연구 논문"} "${name}"의 텍스트야. [p.N]은 페이지 번호야.
"""
${doc}
"""
1) topic: 연구 주제 (논문 제목이 있으면 제목, 없으면 한 줄 요약)
2) findings: 자료에 '보고된 결과' 중 수치가 있는 것 최대 3개. 실험 설정·데이터셋 설명은 제외.
   - text: 결과를 한 문장으로 (수치는 원문 그대로)
   - page: 페이지 번호 (숫자)
   - excerpt: 근거가 되는 원문 문장을 한 글자도 바꾸지 말고 그대로 복사
결과가 없으면 findings는 빈 배열.
JSON 형식: {"topic":"...","findings":[{"text":"...","page":1,"excerpt":"..."}]}`});
  const findings = [];
  for (const f of arr(out.findings, 3)) {
    const ex = norm(f && f.excerpt); if (!ex || ex.length < 8) continue;
    // grounding check: the excerpt must really exist in the document
    let page = pages.find(p => p.n === Number(f.page) && norm(p.text).includes(ex));
    if (!page) page = pages.find(p => norm(p.text).includes(ex));
    if (!page) continue;
    findings.push({text: short(f.text || ex, 160), page: page.n, excerpt: ex});
  }
  if (!findings.length) notes.unshift(T(ctx, "자료에서 수치로 된 결과를 찾지 못했어요. 결과는 인터뷰에서 확인할게요.", "No numeric results found in the material. Results will be checked in the interview."));
  return {topic: short(out.topic || name, 120), findings, notes, _credits: out._credits};
}

/* 3. next interview question */
async function nextQuestion({topic, findings, competencies, transcript, extra}, ctx) {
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
지원 직무의 요구 역량: ${(competencies || []).join(", ") || "없음"}
지금까지의 대화:
${transcriptText(transcript) || "(아직 없음)"}

아직 다루지 않은 주제: ${left.map(k => `${k}(${KEY_TAG[k]})`).join(", ") || "없음"}
규칙:
- 직전 답변이 너무 짧거나 모호하면(그리고 "모르겠어요"가 아니면) 같은 주제로 구체화 질문을 한 번 해. 이때 key는 "followup".
- 아니면 아직 다루지 않은 주제 중 하나를 골라 질문해. key는 그 주제 영어 키.
- 자료의 결과를 물을 때는 "그 결과에서 본인이 직접 설계·측정·검증한 것"을 물어. 성과를 가정하는 유도 질문은 하지 마.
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
async function buildStarCard({topic, sourceName, sourceKind, findings, transcript, manual}, ctx) {
  const out = await askJSON({fast:false, maxTokens:1400, system:sys(ctx), user:
`연구 주제: ${norm(topic)}
${manual ? `사용자가 직접 입력한 내용: 역할 "${norm(manual.role)}" / 결과 "${norm(manual.result)}"\n` : ""}인터뷰 대화:
${transcriptText(transcript)}

사용자 답변을 근거로 STAR 경험 카드를 만들어 줘. 문장은 1인칭 "~했습니다" 체, 한 문장에 하나의 내용.
- title: 카드 제목 (25자 이내, 본인 행동 중심)
- task: 본인이 맡은 과제 1문장
- action: 본인이 직접 한 행동 2~6문장
- result: 본인 작업으로 달라진 점 0~2문장 (사용자가 말한 것만. 없으면 빈 배열)
- gaps: 자기소개서에 쓰려면 더 확인해야 할 것
각 문장에는 근거가 된 질문 태그를 from에 적어 줘. 사용자가 말하지 않은 수치는 절대 쓰지 마.
JSON 형식: {"title":"...","task":[{"text":"...","from":"개인 역할"}],"action":[{"text":"...","from":"..."}],"result":[{"text":"...","from":"..."}],"gaps":["..."]}`});
  const said = userText(transcript, manual);
  const saidNums = new Set(numbersIn(said));
  let dropped = 0;
  const mk = list => arr(list, 6).map(x => typeof x === "string" ? {text: x} : x).filter(x => x && norm(x.text)).filter(x => {
    const ok = numbersIn(x.text).every(n => saidNums.has(n)); // grounding: no invented numbers
    if (!ok) dropped++;
    return ok;
  }).map(x => ({text: norm(x.text), label: "unverified", ref: {type: "answer", tag: short(x.from || T(ctx, "AI 인터뷰", "AI interview"), 16)}}));
  const S = sourceKind === "pdf"
    ? [{text: T(ctx, `${short(topic, 80)} 연구 (${sourceName})`, `Research: ${short(topic, 80)} (${sourceName})`), label: "source", ref: {type: "source", page: 1, excerpt: topic}}]
    : [{text: T(ctx, `${short(topic, 80)} 연구`, `Research: ${short(topic, 80)}`), label: "unverified", ref: {type: "answer", tag: T(ctx, "직접 입력", "Manual entry")}}];
  const R = (findings || []).filter(f => !f.excluded).map(f => ({text: f.text, label: "source", team: true, ref: {type: "source", page: f.page, excerpt: f.excerpt}}))
    .concat(mk(out.result).slice(0, 2));
  const taskS = mk(out.task).slice(0, 1), A = mk(out.action);
  const gaps = arr(out.gaps, 5);
  if (dropped) gaps.push(T(ctx, "근거가 확인되지 않은 수치가 들어간 문장은 제외했어요", "Sentences with numbers you did not mention were removed"));
  if (!A.length) gaps.push(T(ctx, "본인의 구체적인 행동이 아직 없어요", "No concrete personal actions yet"));
  return {title: short(out.title || topic, 40), S, T: taskS, A, R, gaps, _credits: out._credits};
}

/* 6. competency <-> personal action matching */
async function mapCompetencies({competencies, cards}, ctx) {
  const sentList = (cards || []).flatMap(c => (c.sentences || []).filter(s => s.part !== "S").map(s =>
    `- sentId:${s.id} | cardId:${c.id} | ${s.part} | ${s.team ? "연구팀 결과" : s.label === "user" ? "사용자 확인" : s.label === "source" ? "논문 근거" : "확인 필요"} | ${norm(s.text)}`)).join("\n");
  const out = await askJSON({fast:false, maxTokens:1400, system:sys(ctx), user:
`채용공고 요구 역량:
${(competencies || []).map(c => `- compId:${c.id} | ${c.name} | 공고 문구: "${norm(c.quote)}"`).join("\n")}
지원자 경험 카드의 문장:
${sentList}

각 역량마다, 그 역량을 가장 잘 보여주는 '본인 행동' 문장 하나를 골라 연결해 줘.
- strength: "strong"(직접 보여줌) / "weak"(관련은 있지만 부족) / "none"(맞는 문장 없음)
- 연구팀 결과 문장은 개인 역량의 근거가 될 수 없으니 strong으로 연결하지 마.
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

module.exports = {extractCompetencies, analyzeSource, nextQuestion, summarizeInterview, buildStarCard, mapCompetencies, rankStories};
