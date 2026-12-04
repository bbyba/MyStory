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
/* which section of the posting a line is in: required / preferred / duty */
function sectionOf(jd, quote) {
  const lines = String(jd || "").split("\n"); const q = norm(quote).slice(0, 40);
  let idx = q ? lines.findIndex(l => norm(l).includes(q)) : -1;
  if (idx < 0) return "";
  if (/(우대|가산|preferred|nice[- ]to[- ]have|bonus|plus)/i.test(lines[idx])) return "preferred";
  for (let i = idx - 1; i >= 0; i--) {
    const l = lines[i].trim(); if (!l || l.length > 60) continue;
    if (/(우대|가산|preferred|nice[- ]to[- ]have|bonus|plus|desired)/i.test(l)) return "preferred";
    if (/(자격|필수|요건|requirements?|qualifications?|must|minimum|basic)/i.test(l)) return "required";
    if (/(담당|주요\s*업무|업무\s*내용|하는\s*일|responsibilit|what you.?ll do|role|duties|직무\s*내용)/i.test(l)) return "duty";
  }
  return "";
}
const simTok = (a, b) => { const A = new Set(toks(a)), B = new Set(toks(b)); if (!A.size || !B.size) return 0; let n = 0; for (const w of A) if (B.has(w)) n++; return n / Math.min(A.size, B.size); };
async function extractCompetencies({title, company, jd}, ctx) {
  const lines = jdLines(jd);
  const jdN = norm(jd), jdL = jdN.toLowerCase();
  let out = null;
  try {
    out = await askJSON({fast:true, maxTokens:1400, system:sys(ctx), user:
`지원 직무: ${norm(title)}${company ? `\n회사: ${norm(company)}` : ""}
채용공고:
"""
${String(jd || "").slice(0, 10000)}
"""
이 채용공고에서 지원자가 연구·프로젝트 경험으로 증명해야 하는 핵심 역량을 4~6개 뽑아 줘. 중요한 순서로.
- 담당 업무와 자격 요건(필수)을 먼저, 우대 사항은 그다음. 서로 겹치는 역량은 하나로 합쳐.
- "AI 역량", "문제 해결 능력"처럼 일반적인 이름 대신 공고의 구체적인 기술·업무가 드러나게 이름 지어 (예: "LLM 파인튜닝", "대규모 분산 학습", "영상 결함 검출 모델 개발", "실험 설계·평가").
- 학위·전공 조건, 경력 연수, 근무 조건, 급여, 채용 절차, 병역, 복지 같은 항목은 역량이 아니니 제외해. 협업·커뮤니케이션 같은 소프트 스킬은 공고가 강조할 때만 최대 1개.
- name: 짧은 역량 이름 (한국어 2~14자 / 영어 2~5단어)
- quote: 그 역량의 근거가 되는 채용공고 문장을 한 줄 그대로 복사 (바꾸거나 요약하지 말 것)
- type: "required"(담당 업무·자격 요건) / "preferred"(우대 사항)
- keywords: 공고에 실제로 나온 구체적인 기술·도구·방법 단어 1~5개 (공고 표기 그대로, 예: "PyTorch", "분산 학습", "A/B 테스트")
- evidence: 이 역량을 증명하려면 지원자가 보여줘야 할 것 한 구절 (예: "직접 구현한 학습 파이프라인과 처리 속도 개선 수치")
JSON 형식: {"competencies":[{"name":"...","quote":"...","type":"required","keywords":["..."],"evidence":"..."}]}`});
  } catch (e) { console.error(JSON.stringify({extractCompetencies: "ai_failed", msg: String(e && e.message)})); }
  let comps = arr(out && out.competencies, 8).filter(c => c && !NOT_SKILL.test(norm(c.name) + " " + norm(c.quote))).map(c => {
    const name = short(c && c.name, 40);
    let quote = norm(c && c.quote).replace(/^["“]|["”]$/g, "");
    const exact = !!quote && jdN.includes(quote);
    if (!exact) quote = closestLine(quote + " " + name, lines) || "";
    // keywords must really be in the posting
    const keywords = [...new Set((Array.isArray(c.keywords) ? c.keywords : []).map(k => norm(k)).filter(k => k && k.length <= 30 && jdL.includes(k.toLowerCase())))].slice(0, 5);
    const sec = sectionOf(jd, quote);
    const type = sec === "preferred" ? "preferred" : sec ? "required" : (c.type === "preferred" ? "preferred" : "required");
    return {name, quote, type, keywords, evidence: short(c.evidence, 80), exact};
  }).filter(c => c.name && !NOT_SKILL.test(c.quote));
  // merge near-duplicates (same idea, different wording)
  const merged = [];
  for (const c of comps) {
    const d = merged.find(m => simTok(m.name, c.name) >= 0.67 || (m.exact && c.exact && m.quote === c.quote));
    if (d) { d.keywords = [...new Set(d.keywords.concat(c.keywords))].slice(0, 5); continue; }
    merged.push(c);
  }
  comps = merged;
  let fallback = false;
  if (comps.length < 2) {
    // the model gave nothing usable → use the posting's own requirement lines
    fallback = true;
    const picked = lines.filter(l => !DEGREE_ONLY.test(l)).slice(0, 5);
    comps = picked.map(l => ({name: shortName(l), quote: l, type: sectionOf(jd, l) === "preferred" ? "preferred" : "required", keywords: (l.match(/[A-Za-z][A-Za-z0-9.+#/-]{1,20}/g) || []).slice(0, 4), evidence: ""}));
  }
  // required first, keep the model's order inside each group
  comps = comps.filter(c => c.type !== "preferred").concat(comps.filter(c => c.type === "preferred")).slice(0, 6)
    .map(({exact, ...c}) => ({...c, quote: c.quote || T(ctx, "(공고에서 직접 찾지 못했어요 — 확인이 필요해요)", "(Not found word-for-word in the posting — please check)")}));
  if (!comps.length) throw new Error(T(ctx, "역량을 찾지 못했어요. 채용공고의 담당 업무·자격 요건 부분을 붙여넣어 주세요.", "No competencies found. Paste the duties and requirements part of the posting."));
  return {competencies: comps, fallback, _credits: out && out._credits};
}

/* 2. paper / README text -> topic + team-level results with exact excerpts
   Long documents (theses, 30+ page papers) are cleaned and read by section:
   repeated headers/footers and page numbers are removed, the reference list is cut,
   and the parts that hold results, setup and contributions are kept first. */
const SEC_RULES = [
  ["abstract", /^(abstract|초록|요\s*약|국문\s*초록|summary)\b/i, 10],
  ["contrib", /^(author\s*contributions?|contributions?\s*statement|acknowledg|감사의\s*글|저자\s*기여)/i, 9],
  ["concl", /^(conclusions?|concluding|limitations?|future\s*work|결\s*론|맺음말|한계)/i, 8],
  ["results", /^(results?|evaluation|experimental\s*results|main\s*results|analysis|discussion|ablation|error\s*analysis|결\s*과|평\s*가|분\s*석|논\s*의|실험\s*결과)/i, 7],
  ["exp", /^(experiments?|experimental\s*(setup|settings?)|setup|implementation(\s*details)?|training\s*details|datasets?|data|baselines?|benchmark|실\s*험|데이터|구현|학습\s*설정)/i, 6],
  ["intro", /^(introduction|서\s*론|들어가며)/i, 5],
  ["method", /^(method(ology)?|approach|proposed|model|framework|architecture|system|제안|방\s*법|모\s*델|시스템)/i, 3],
  ["related", /^(related\s*work|background|preliminar|literature|선행\s*연구|관련\s*연구|이론적\s*배경|배\s*경)/i, 1],
  ["refs", /^(references|bibliography|참고\s*문헌|works\s*cited)\s*$/i, 0],
  ["appendix", /^(appendix|appendices|부\s*록|supplementary)/i, 2]
];
function headingOf(line) {
  const l = String(line).trim().replace(/^##\s*/, "");
  if (l.length < 3 || l.length > 70 || /[.。:;,]$/.test(l) && !/^\d/.test(l)) return null;
  const body = l.replace(/^(?:chapter\s+\d+[.:]?\s*|제\s*\d+\s*장\.?\s*|(?:\d+|[ivx]+|[A-Z])(?:\.\d+)*\.?\s+)/i, "");
  if (body === l && !/^##/.test(String(line).trim()) && !/^[A-Z가-힣]/.test(l)) return null;
  for (const [k, re, w] of SEC_RULES) if (re.test(body)) return {k, w, sub: /^\d+\.\d/.test(l)};
  return null;
}
function cleanPages(pages) {
  // lines that repeat on many pages = running headers/footers
  const freq = new Map();
  for (const p of pages) for (const l of new Set(p.text.split("\n").map(x => x.trim().replace(/\d+/g, "#")).filter(x => x && x.length < 120))) freq.set(l, (freq.get(l) || 0) + 1);
  const minRep = Math.max(3, Math.ceil(pages.length * 0.4));
  return pages.map(p => ({n: p.n, text: p.text.split("\n").filter(l => {
    const t = l.trim(); if (!t) return true;
    if (/^(page\s*)?[-–]?\s*\d{1,3}\s*[-–]?$|^\d{1,3}\s*\/\s*\d{1,3}$|^[ivxlc]{1,6}$/i.test(t)) return false;   // page numbers
    return !(pages.length >= 4 && freq.get(t.replace(/\d+/g, "#")) >= minRep);
  }).join("\n").replace(/([a-z])-\n([a-z])/g, "$1$2").replace(/[ \t]+/g, " ")}));
}
/* → {doc, total, full, sentPages, sections} */
function prepareDoc(pages, kws, opt = {}) {
  const FULL_LIMIT = opt.full || 50000, BUDGET = opt.budget || 42000;
  const clean = cleanPages(pages);
  // segments of ~1,500 chars, each tagged with page and section
  const FADE = {front: [3000, 2], abstract: [3000, 2], intro: [5000, 2], concl: [4000, 3], contrib: [3000, 2], results: [15000, 4], exp: [15000, 4], appendix: [6000, 1]};
  const segs = []; let sec = {k: "front", w: 6}; let since = 0; let afterRefs = false; const seen = new Set();
  const totalChars = clean.reduce((x, p) => x + p.text.length, 0); let pos = 0;
  for (const p of clean) {
    let buf = "";
    // a section's priority fades after a while: a missed heading must not make 20 pages look like "abstract"
    const flush = () => { if (buf.trim()) { const cap = FADE[sec.k]; segs.push({n: p.n, sec: sec.k, w: cap && since > cap[0] ? cap[1] : sec.w, text: buf.trim(), refs: afterRefs}); since += buf.length; } buf = ""; };
    for (const line of p.text.split("\n")) {
      const h = headingOf(line);
      if (h && !(h.k === "refs" && pos < totalChars * 0.3)) {
        flush(); seen.add(h.k);
        if (h.k === "refs") afterRefs = true;
        else if (h.k === "appendix" || h.k === "contrib") afterRefs = false;   // text after the reference list that still matters
        if (!(h.sub && ["results", "exp", "method"].includes(sec.k) && h.k === "method")) { sec = h; since = 0; }
      }
      buf += line + "\n"; pos += line.length + 1;
      if (buf.length > 1500 && /[.。!?]\s*$/.test(line)) flush();
    }
    flush();
  }
  const body = segs.filter(s => !s.refs && s.sec !== "refs");
  const total = body.reduce((x, s) => x + s.text.length, 0);
  const KEYW = /(we propose|we introduce|our contributions?|in this (paper|work|thesis)|we (achieve|obtain|improve|outperform)|본\s*(논문|연구)에서는|제안한|기여|achiev|outperform|improv|state[- ]of[- ]the[- ]art|sota|accuracy|f1|bleu|chrf|comet|rouge|auc|map\b|wer|perplexity|latency|throughput|speed-?up|gpu|a100|h100|v100|tpu|dataset|corpus|epochs?|batch size|learning rate|정확도|성능|향상|감소|단축|데이터셋)/gi;
  const kwSet = new Set((kws || []).filter(w => w.length >= 2));
  const score = s => {
    const t = s.text.toLowerCase();
    let sc = s.w * 4 + Math.min(15, (s.text.match(KEYW) || []).length * 3) + Math.min(8, (s.text.match(/\d+\.\d+|\d+\s*%/g) || []).length);
    if (kwSet.size) sc += Math.min(10, [...kwSet].filter(w => t.includes(w)).length * 2);
    if (s.sec === "front" && s.w > 2) sc += 10;   // title, authors, abstract when there is no heading
    return sc;
  };
  let chosen;
  if (total <= FULL_LIMIT) chosen = new Set(body.map((s, i) => i));
  else {
    chosen = new Set(); let used = 0;
    // always: the start of the document (title/abstract) and the first intro segment (contribution list)
    const must = [0, body.findIndex(s => s.sec === "abstract"), body.findIndex(s => s.sec === "intro"), body.findIndex(s => s.sec === "concl")].filter(i => i >= 0);
    for (const i of must) if (!chosen.has(i)) { chosen.add(i); used += body[i].text.length; }
    const order = body.map((s, i) => [i, score(s)]).sort((a, b) => b[1] - a[1]);
    for (const [i] of order) { if (chosen.has(i)) continue; if (used + body[i].text.length > BUDGET) continue; chosen.add(i); used += body[i].text.length; }
  }
  // keep document order; mark gaps
  let doc = "", lastPage = null, lastIdx = -2;
  body.forEach((s, i) => {
    if (!chosen.has(i)) return;
    if (lastIdx >= 0 && i !== lastIdx + 1) doc += "\n[…]\n";
    if (s.n !== lastPage) { doc += `\n[p.${s.n}]\n`; lastPage = s.n; }
    doc += s.text + "\n"; lastIdx = i;
  });
  return {doc: doc.trim(), total, full: total <= FULL_LIMIT, sentPages: new Set(body.filter((s, i) => chosen.has(i)).map(s => s.n)).size, sections: [...seen]};
}

async function analyzeSource({kind, name, pages, comps}, ctx) {
  pages = (pages || []).map(p => ({n: p.n, text: String(p.text || "")}));
  const notes = [T(ctx, "자료에 있는 결과는 연구팀의 결과예요. 본인의 역할과 기여는 인터뷰에서 따로 확인합니다.", "Results in the material belong to the research team. Your own role and contribution are checked in the interview.")];
  if (!pages.some(p => p.text.trim())) {
    const topic = kind === "github" ? (String(name).split("/").filter(Boolean).pop() || name) : String(name).replace(/\.(pdf|md|txt)$/i, "");
    return {topic, findings: [], notes: [T(ctx, "자료에서 읽을 수 있는 내용이 없어요. 결과는 인터뷰에서 확인할게요.", "No readable content in the material. Results will be checked in the interview.")].concat(notes)};
  }
  const compList = (comps || []).map(c => typeof c === "string" ? {name: c} : c).filter(c => c && c.name).slice(0, 6);
  const prep = prepareDoc(pages, toks(compList.map(c => c.name + " " + (c.quote || "")).join(" ")));
  const doc = prep.doc, total = prep.total, FULL_LIMIT = 50000;
  const isThesis = pages.length >= 60 || /(학위\s*논문|thesis|dissertation)/i.test((pages[0] || {}).text || "");
  const out = await askJSON({fast:false, maxTokens:2000, system:sys(ctx), user:
`다음은 지원자가 올린 ${kind === "github" ? "공개 저장소 문서(README 등)" : isThesis ? "학위논문" : "연구 논문"} "${name}"의 텍스트야${total > FULL_LIMIT ? " (분량이 많아 초록·서론·실험·결과·결론 위주로 골라 담았고, 생략한 곳은 […]로 표시)" : ""}. [p.N]은 페이지(또는 구간) 번호야. PDF에서 뽑은 텍스트라 줄바꿈·띄어쓰기가 어색할 수 있어.
${compList.length ? `지원 직무의 요구 역량: ${compList.map(c => c.name).join(", ")}\n` : ""}
"""
${doc}
"""
1) topic: 연구 주제 (논문 제목이 있으면 제목, 없으면 한 줄 요약)
2) problem: 이 연구가 해결하려는 문제 한 문장
3) method: 제안하거나 사용한 방법 한 문장
4) experiments: 논문에서 수행한 실험·비교·분석 최대 6개. 각 항목은 짧은 구절 (예: "beam size 1/4/8 비교", "pivot 언어별 ablation"). 인터뷰에서 지원자의 역할을 물을 때 쓰여.
5) findings: 이 연구가 보고한 결과와 기여 최대 5개. 초록(Abstract)·서론의 기여 목록("Our contributions", "We propose/introduce/release")·결과·결론 문장에서 찾아.
   - kind: "result"(수치가 있는 결과) / "claim"(수치 없는 결과 주장) / "contribution"(새 방법·데이터·도구 같은 기여)
   - text: 한 문장 요약 (원문에 없는 수치 금지)
   - page: 페이지 번호 (숫자)
   - excerpt: 근거가 되는 원문 문장을 그대로 복사. 표는 글자가 섞이기 쉬우니 본문 문장을 우선해.
6) facts: 연구 수행의 구체적인 세부 정보 최대 12개. 자기소개서에서 "어떤 조건·도구로 했는지"를 구체적으로 쓰는 데 쓰여.${compList.length ? " 요구 역량과 관련된 세부 정보(관련 도구·데이터·실험 규모 등)를 먼저 골라." : ""}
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
  console.log(JSON.stringify({analyzeSource: true, pages: pages.length, chars: total, full: prep.full, sentPages: prep.sentPages, sections: prep.sections, proposed: arr(out.findings, 5).length, kept: findings.length, dropped}));
  // author-contribution statement: must exist in the paper (same tolerant check)
  let contribution = null;
  const ce = out.contribution && norm(out.contribution.excerpt);
  if (ce && ce.length >= 15) {
    const cp = pages.find(p => p.n === Number(out.contribution.page) && grounded(ce, p)) || pages.find(p => grounded(ce, p));
    if (cp) contribution = {text: short(ce, 400), page: cp.n};
  }
  const overview = {problem: short(out.problem, 220), method: short(out.method, 220), experiments: arr(out.experiments, 6).map(x => short(x, 90))};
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

/* 6. competency <-> personal action matching
   The server ranks candidate sentences per competency by rules (asked under that competency,
   posting keywords, own action, measurable result) and gives the model the top ones as hints.
   If the model links nothing but a clear rule candidate exists, that candidate is linked as "weak". */
const kwNorm = t => String(t || "").toLowerCase().replace(/[\s.\-_·/]+/g, "");   // "Node js" = "Node.js" = "nodejs"
const kwHits = (text, kws) => { const t = kwNorm(text); return (kws || []).filter(k => k && kwNorm(k).length >= 2 && t.includes(kwNorm(k))); };
function candScore(c, s) {
  if (!s || s.part === "S" || s.team || s.ex) return -1;
  let sc = 0;
  if (s.ref && s.ref.tag && norm(s.ref.tag) === norm(c.name)) sc += 4;
  sc += kwHits(s.text, c.keywords).length * 2;
  sc += Math.min(3, toks(s.text).filter(w => toks(c.name + " " + (c.quote || "")).includes(w)).length);
  if (HAS_OWN(s.text) || s.part === "A") sc += 1;
  if (hasMetric(s.text)) sc += 1;
  if (s.label === "user") sc += 1;
  return sc;
}
async function mapCompetencies({competencies, cards}, ctx) {
  competencies = (competencies || []).map(c => ({...c, keywords: Array.isArray(c.keywords) ? c.keywords.slice(0, 5) : []}));
  const all = (cards || []).flatMap(c => (c.sentences || []).map(s => ({card: c.id, s})));
  const cands = Object.fromEntries(competencies.map(c => [c.id, all.map(x => ({...x, sc: candScore(c, x.s)})).filter(x => x.sc >= 2).sort((a, b) => b.sc - a.sc).slice(0, 3)]));
  const sentList = (cards || []).flatMap(c => (c.sentences || []).filter(s => s.part !== "S").map(s =>
    `- sentId:${s.id} | cardId:${c.id} | ${s.part} | ${s.team ? "연구팀 결과" : s.label === "user" ? "사용자 확인" : s.label === "source" ? "논문 근거" : "확인 필요"}${s.ref && s.ref.tag ? ` | 질문: ${short(s.ref.tag, 30)}` : ""} | ${norm(s.text)}`)).join("\n");
  let out = {};
  try {
    out = await askJSON({fast:false, maxTokens:1400, system:sys(ctx), user:
`채용공고 요구 역량:
${competencies.map(c => `- compId:${c.id} | ${c.name}${c.type === "preferred" ? " (우대)" : ""} | 공고 문구: "${norm(c.quote)}"${c.keywords.length ? ` | 공고 키워드: ${c.keywords.join(", ")}` : ""}${c.evidence ? ` | 필요한 근거: ${norm(c.evidence)}` : ""}${(cands[c.id] || []).length ? ` | 후보: ${cands[c.id].map(x => x.s.id).join(", ")}` : ""}`).join("\n")}
지원자 경험 카드의 문장:
${sentList}

각 역량마다, 그 역량을 가장 잘 보여주는 '본인 행동' 문장 하나를 골라 연결해 줘.
- strength: "strong"(공고가 요구하는 일을 본인이 직접 했고, 공고 키워드나 필요한 근거와 맞음) / "weak"(관련은 있지만 부족) / "none"(맞는 문장 없음)
- 연구팀 결과 문장은 개인 역량의 근거가 될 수 없으니 strong으로 연결하지 마.
- "질문:"은 그 문장이 어떤 역량에 대한 인터뷰 질문의 답에서 나왔는지 알려 줘. "후보"는 규칙으로 고른 후보 문장이야. 둘 다 참고만 하고, 내용이 실제로 맞는지 판단해.
- 한 문장을 여러 역량에 연결해도 되지만, 더 잘 맞는 다른 문장이 있으면 그 문장을 골라.
- rationale: 판단 이유 한 문장 (80자 이내, 공고 문구와 본인 행동을 함께 언급)
- none이면 sentId와 cardId는 null.
JSON 형식: {"links":[{"compId":"...","cardId":"...","sentId":"...","strength":"strong","rationale":"..."}]}`});
  } catch (e) { console.error(JSON.stringify({mapCompetencies: "ai_failed", msg: String(e && e.message)})); }
  const sents = {}; for (const x of all) sents[x.s.id] = x;
  let rescued = 0;
  const links = competencies.map(c => {
    const l = (Array.isArray(out.links) ? out.links : []).find(x => x && x.compId === c.id) || {};
    const hit = l.sentId && sents[l.sentId];
    if (!hit || hit.s.part === "S" || !["strong", "weak"].includes(l.strength)) {
      const best = (cands[c.id] || [])[0];
      if (best && best.sc >= 5) {   // asked under this competency + own action, or several posting keywords
        rescued++;
        return {compId: c.id, cardId: best.card, sentId: best.s.id, strength: "weak", hits: kwHits(best.s.text, c.keywords), auto: true,
          rationale: T(ctx, `이 역량 질문에 답한 문장이라 연결했어요. 공고의 "${short(c.quote, 30)}"와 맞는지 확인해 주세요.`, `Linked because it answers this competency's question. Check that it fits "${short(c.quote, 30)}".`)};
      }
      return {compId: c.id, cardId: null, sentId: null, strength: "none", hits: [], rationale: norm(l.rationale) || T(ctx, "이 역량을 보여주는 본인 행동을 찾지 못했어요. 인터뷰에서 보완하거나 다른 경험을 추가해 보세요.", "No personal action shows this competency yet. Add it in the interview or add another experience.")};
    }
    let strength = l.strength;
    if (hit.s.team && strength === "strong") strength = "weak";
    return {compId: c.id, cardId: hit.card, sentId: l.sentId, strength, hits: kwHits(hit.s.text, c.keywords), rationale: short(norm(l.rationale), 160) + (hit.s.label === "unverified" ? T(ctx, " 단, 이 문장은 아직 사용자 확인 전이에요.", " Note: you have not confirmed this sentence yet.") : "")};
  });
  if (rescued) console.log(JSON.stringify({mapCompetencies: true, rescued}));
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

/* Paper details most related to one competency (keywords, name, quote), best first. */
function relevantFacts(comp, facts, n) {
  const want = new Set(toks([comp.name, comp.quote, ...(comp.keywords || []), comp.evidence].join(" ")));
  const kw = (comp.keywords || []).map(k => String(k).toLowerCase());
  return (facts || []).map(f => {
    const t = String(f.text || "").toLowerCase();
    return {f, sc: toks(f.text).filter(w => want.has(w)).length + kw.filter(k => t.includes(k)).length * 2};
  }).filter(x => x.sc > 0).sort((a, b) => b.sc - a.sc).slice(0, n).map(x => x.f);
}
/* question = main question for a competency, or a follow-up (why: "own" | "num" | "more") that refers to the last answer */
async function planQuestion({comp, jobTitle, topic, facts, recent, why, lastAnswer, asked, experiments}, ctx) {
  comp = comp || {}; comp.keywords = Array.isArray(comp.keywords) ? comp.keywords.slice(0, 5) : [];
  facts = (facts || []).filter(f => f && f.text);
  const rel = relevantFacts(comp, facts, 3);
  const exps = (experiments || []).filter(x => toks(x).some(w => toks([comp.name, comp.quote, ...comp.keywords].join(" ")).includes(w))).slice(0, 2);
  const quoteOk = comp.quote && !/^\(/.test(comp.quote);
  const en = ctx && ctx.lang === "en";
  const FB = {
    main: rel[0]
      ? T(ctx, `논문에 "${short(rel[0].text, 50)}"(이)라고 되어 있어요. 공고의 "${short(quoteOk ? comp.quote : comp.name, 40)}"와 관련해 이 부분에서 직접 한 일과, 그 결과 무엇이 얼마나 달라졌는지 알려 주세요.`,
          `The paper says "${short(rel[0].text, 50)}". For "${short(quoteOk ? comp.quote : comp.name, 40)}" in the posting, what did you do yourself there, and what changed as a result?`)
      : quoteOk
        ? T(ctx, `공고에서 "${short(comp.quote, 60)}"을(를) 요구해요. 이와 관련해 연구에서 직접 한 일과, 그 결과 무엇이 얼마나 달라졌는지 알려 주세요.`, `The posting asks for "${short(comp.quote, 60)}". What did you do yourself in your research that shows this, and what changed as a result (with numbers if you can)?`)
        : T(ctx, `"${comp.name}" 역량을 보여줄 수 있는 경험이 있나요? 직접 한 일과 그 결과를 수치와 함께 알려 주세요.`, `Do you have an experience that shows "${comp.name}"? Tell me what you did yourself and the result, with numbers if you can.`),
    own: T(ctx, "그중 본인이 직접 한 부분은 무엇인가요? 팀이 함께 한 일과 구분해서 알려 주세요.", "Which part of that did you do yourself? Please separate it from what the team did together."),
    num: T(ctx, `‘${comp.name}’ 관련해서 말씀하신 일로 무엇이 얼마나 달라졌나요? 정확도·속도·시간·규모처럼 숫자로 알려 주세요.`, `What changed, and by how much, because of what you did for "${comp.name}"? Give a number such as accuracy, speed, time or scale.`),
    more: T(ctx, `‘${comp.name}’ 역량을 더 잘 보여줄 수 있는 경험이나 결과가 있나요? 본인이 한 일과 수치를 함께 알려 주세요.`, `Is there another experience or result that shows "${comp.name}" better? Tell me what you did and any numbers.`)
  };
  const mode = ["own", "num", "more"].includes(why) ? why : "main";
  const fallback = FB[mode];
  const GOAL = {
    main: `이 역량과 관련해 지원자가 '직접 한 일'과 '그 결과(가능하면 수치)'를 끌어내는 첫 질문을 만들어.
- 논문 세부 정보나 실험 중 이 역량과 가장 관련 있는 것 하나를 짚어서 구체적으로 물어 (예: "논문에 ~라고 되어 있는데, 그중 직접 맡은 부분은…"). 관련 정보가 없으면 공고 문구를 짚어.
- 공고 키워드가 있으면 그 기술·도구를 실제로 어떻게 썼는지 묻는 방향이면 좋아.`,
    own: `직전 답변에서 팀이 한 일과 본인이 한 일이 구분되지 않아. 답변의 핵심 작업 하나를 짧게 짚어서, 그중 본인이 직접 맡은 부분(무엇을, 어떤 판단으로)을 묻는 후속 질문을 만들어.`,
    num: `직전 답변에 본인 행동은 있지만 결과 수치가 없어. 답변에서 말한 작업을 짧게 짚고, 그 작업으로 달라진 것을 어떤 지표로 말할 수 있는지(예: ${comp.evidence ? short(comp.evidence, 40) + " 같은" : "정확도·속도·시간·규모·건수 같은"} 것) 묻는 후속 질문을 만들어. 수치를 모르면 대략적인 규모나 비교 기준이라도 말해 달라고 해.`,
    more: `이 역량의 근거가 아직 약해. 지금까지 답변에서 다루지 않은 다른 경험(다른 실험, 프로젝트, 수업, 인턴 등)을 묻는 질문을 만들어. 공고 문구나 키워드를 짚어.`
  }[mode];
  let out = null;
  try {
    out = await askJSON({fast:true, maxTokens:450, system:sys(ctx), user:
`지원 직무: ${norm(jobTitle) || "-"}
지금 확인할 요구 역량: ${norm(comp.name)}${comp.type === "preferred" ? " (우대 사항)" : ""}${quoteOk ? `\n공고 문구: "${short(comp.quote, 160)}"` : ""}${comp.keywords.length ? `\n공고 키워드: ${comp.keywords.join(", ")}` : ""}${comp.evidence ? `\n이 역량에 필요한 근거: ${short(comp.evidence, 80)}` : ""}
지원자의 연구: ${norm(topic) || "아직 모름"}
${rel.length ? `이 역량과 관련된 논문 세부 정보(연구팀 전체 정보): ${rel.map(f => short(f.text, 80)).join(" / ")}\n` : ""}${exps.length ? `관련된 논문 실험: ${exps.map(x => short(x, 70)).join(" / ")}\n` : ""}${lastAnswer ? `지원자의 직전 답변: "${short(lastAnswer, 300)}"\n` : (recent || []).length ? `지원자가 앞서 한 말: ${(recent || []).map(x => short(x, 120)).join(" / ")}\n` : ""}${(asked || []).length ? `이미 한 질문(같은 표현 반복 금지): ${(asked || []).slice(-3).map(x => short(x, 60)).join(" / ")}\n` : ""}
${GOAL}
공통 규칙: 질문은 하나만. 지원자가 이미 했다고 가정하지 마. 2문장 이내, ${en ? "English, under 40 words" : "존댓말, 130자 이내"}. 새로운 수치를 만들지 마. 예/아니오로 끝나는 질문은 피해.
JSON 형식: {"question":"..."}`});
  } catch (e) { return {question: fallback, fallback: true}; }
  const q = norm(out && out.question).replace(/^["“]|["”]$/g, "");
  const allowed = new Set(numbersIn([comp.name, comp.quote, comp.evidence, topic, ...comp.keywords, ...rel.map(f => f.text), ...exps, lastAnswer, ...(recent || [])].join(" ")));
  const qs = (q.match(/[?？]/g) || []).length;
  const anchored = mode !== "main" || toks(q).some(w => toks([comp.name, comp.quote, ...comp.keywords, ...rel.map(f => f.text), ...exps].join(" ")).includes(w));
  const repeat = (asked || []).some(x => norm(x) === q);
  const ok = q.length >= 12 && q.length <= (en ? 320 : 220) && qs <= 2 && anchored && !repeat && numbersIn(q).every(n => allowed.has(n)) && (en ? true : /[가-힣]/.test(q));
  if (!ok) console.log(JSON.stringify({planQuestion: "rejected", mode, len: q.length, qs, anchored, repeat}));
  return ok ? {question: q, facts: rel.map(f => f.id).filter(Boolean), _credits: out._credits} : {question: fallback, fallback: true};
}

async function matchRow({comp, answers, context, facts, topic}, ctx) {
  comp = comp || {}; comp.keywords = Array.isArray(comp.keywords) ? comp.keywords.slice(0, 5) : [];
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
공고 문구: "${short(comp.quote, 200)}"${comp.keywords.length ? `\n공고 키워드: ${comp.keywords.join(", ")}` : ""}${comp.evidence ? `\n필요한 근거: ${norm(comp.evidence)}` : ""}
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
  return {sentence, metric, level, reason, facts: cited.map(f => f.id), hits: kwHits(answers.join(" "), comp.keywords), checked, _credits: out._credits};
}

module.exports = {extractCompetencies, analyzeSource, nextQuestion, summarizeInterview, buildStarCard, mapCompetencies, rankStories, draftStory, planQuestion, matchRow};
module.exports._test = {prepareDoc, cleanPages, headingOf};
