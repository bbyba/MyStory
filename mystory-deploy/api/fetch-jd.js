/* POST /api/fetch-jd  {url}  → {title, company, text, structured, via}
   Fetches a public job-posting page and extracts the posting text. In order:
   1. Known job-board APIs (Greenhouse, Lever, Workday, LinkedIn guest page)
   2. JobPosting structured data (JSON-LD) — most job boards and career sites
   3. App state embedded in the page (__NEXT_DATA__ / __NUXT__ / window.__… JSON), e.g. Wanted
   4. Detail iframes (Saramin, JobKorea and sites that put the posting in an iframe)
   5. The page's main text
   If the posting is an image, says so (the user then pastes the text). */
const {ACCESS_CODE} = require("./_lib");
const F = require("./_fetch");

const MAX_TEXT = 12000;
const htmlToText = h => F.htmlToText(h);
const clean = t => String(t || "").replace(/\n{3,}/g, "\n\n").trim();

function findJobPosting(html) {
  const blocks = html.match(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi) || [];
  for (const b of blocks) {
    let data; try { data = JSON.parse(b.replace(/^<script[^>]*>|<\/script>$/gi, "").trim()); } catch (e) { continue; }
    const items = [].concat(data, data && data["@graph"] || []).flat();
    const jp = items.find(x => x && (x["@type"] === "JobPosting" || [].concat(x["@type"]).includes("JobPosting")));
    if (jp) return {
      title: htmlToText(jp.title || ""),
      company: htmlToText((jp.hiringOrganization && (jp.hiringOrganization.name || jp.hiringOrganization)) || ""),
      text: htmlToText([jp.description, jp.qualifications, jp.responsibilities, jp.skills, jp.experienceRequirements, jp.educationRequirements && (jp.educationRequirements.credentialCategory || jp.educationRequirements)].filter(x => typeof x === "string").join("\n\n"))
    };
  }
  return null;
}

/* Embedded app state: collect long text fields whose key looks like posting content. */
const GOOD_KEY = /(desc|intro|task|duty|duties|responsib|require|qualif|prefer|skill|role|position|job_?detail|content|detail|mission|what_?you|who_?you|업무|자격|우대)/i;
const BAD_KEY = /(benefit|welfare|salary|address|location|logo|image|url|seo|meta|privacy|cookie|notice|policy|footer|company_?description|faq)/i;
function findAppState(html) {
  const blobs = [];
  const nd = html.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i); if (nd) blobs.push(nd[1]);
  for (const m of html.matchAll(/<script[^>]*>\s*(?:window\.)?(__NUXT__|__INITIAL_STATE__|__PRELOADED_STATE__|__APOLLO_STATE__)\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/gi)) blobs.push(m[2]);
  for (const m of html.matchAll(/<script[^>]+type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi)) if (m[1].length > 2000) blobs.push(m[1]);
  let best = null;
  for (const b of blobs) {
    let data; try { data = JSON.parse(b); } catch (e) { continue; }
    const parts = []; let title = "", company = "";
    const seen = new Set();
    (function walk(o, key, depth) {
      if (depth > 14 || o == null) return;
      if (typeof o === "string") {
        const s = o.trim();
        if (/^(title|position|job_?title|name)$/i.test(key) && !title && s.length > 3 && s.length < 100 && depth > 2) title = s;
        if (/company_?name/i.test(key) && !company && s.length < 60) company = s;
        if (s.length >= 15 && GOOD_KEY.test(key) && !BAD_KEY.test(key) && !seen.has(s) && !/^https?:\/\//.test(s)) { seen.add(s); parts.push({key, text: /<\w+[^>]*>/.test(s) ? htmlToText(s) : s}); }
        return;
      }
      if (Array.isArray(o)) { o.forEach(x => walk(x, key, depth + 1)); return; }
      if (typeof o === "object") for (const [k, v] of Object.entries(o)) walk(v, k, depth + 1);
    })(data, "", 0);
    const text = parts.map(p => `[${p.key}]\n${p.text}`).join("\n\n");
    if (!best || text.length > best.text.length) best = {title, company, text};
  }
  return best && best.text.length > 120 ? best : null;
}

/* Job boards with a public JSON API */
async function knownBoard(u) {
  const h = u.hostname, p = u.pathname.split("/").filter(Boolean);
  // Greenhouse: boards.greenhouse.io/{board}/jobs/{id}  or job-boards.greenhouse.io/...
  if (/greenhouse\.io$/i.test(h) && p.includes("jobs")) {
    const board = p[0], id = p[p.indexOf("jobs") + 1];
    const r = await F.fetchText(`https://boards-api.greenhouse.io/v1/boards/${board}/jobs/${id}`, {accept: "application/json"});
    const j = JSON.parse(r.text);
    return {title: j.title || "", company: board, text: htmlToText(F.decode(j.content || "")), via: "greenhouse"};
  }
  // Lever: jobs.lever.co/{company}/{id}
  if (/^jobs\.lever\.co$/i.test(h) && p.length >= 2) {
    const r = await F.fetchText(`https://api.lever.co/v0/postings/${p[0]}/${p[1]}`, {accept: "application/json"});
    const j = JSON.parse(r.text);
    const lists = (j.lists || []).map(l => `## ${l.text}\n${htmlToText(l.content)}`).join("\n\n");
    return {title: j.text || "", company: p[0], text: clean([j.descriptionPlain || htmlToText(j.description), lists, j.additionalPlain].filter(Boolean).join("\n\n")), via: "lever"};
  }
  // Workday: {tenant}.wdN.myworkdayjobs.com/[locale/]{site}/job/{...}
  if (/\.myworkdayjobs\.com$/i.test(h) && p.includes("job")) {
    const tenant = h.split(".")[0];
    const site = p[p.indexOf("job") - 1];
    const rest = p.slice(p.indexOf("job")).join("/");
    const r = await F.fetchText(`https://${h}/wday/cxs/${tenant}/${site}/${rest}`, {accept: "application/json", headers: {"Content-Type": "application/json"}});
    const j = JSON.parse(r.text).jobPostingInfo || {};
    return {title: j.title || "", company: tenant, text: htmlToText(j.jobDescription || ""), via: "workday"};
  }
  // LinkedIn: guest job page has the description without login
  if (/(^|\.)linkedin\.com$/i.test(h) && /jobs/.test(u.pathname)) {
    const id = (u.pathname.match(/(\d{8,})/) || [])[1] || u.searchParams.get("currentJobId");
    if (id) {
      const r = await F.fetchText(`https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${id}`);
      const desc = (r.text.match(/<div[^>]+class="[^"]*(show-more-less-html__markup|description__text)[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/section>/i) || r.text.match(/<div[^>]+class="[^"]*show-more-less-html__markup[^"]*"[^>]*>([\s\S]*?)<\/div>/i) || [])[2] || "";
      const title = htmlToText((r.text.match(/<h2[^>]*top-card-layout__title[^>]*>([\s\S]*?)<\/h2>/i) || [])[1] || "");
      const company = htmlToText((r.text.match(/topcard__org-name-link[^>]*>([\s\S]*?)<\/a>/i) || [])[1] || "");
      return {title, company, text: htmlToText(desc || r.text), via: "linkedin"};
    }
  }
  return null;
}

/* Saramin / JobKorea / others: the posting body lives in an iframe */
function detailFrames(html, pageUrl) {
  const u = new URL(pageUrl), out = [];
  if (/saramin\.co\.kr$/i.test(u.hostname)) {
    const rec = u.searchParams.get("rec_idx") || (html.match(/rec_idx[=:"'\s]+(\d{6,})/) || [])[1];
    if (rec) out.push(`https://www.saramin.co.kr/zf_user/jobs/relay/view-detail?rec_idx=${rec}&rec_seq=0`);
  }
  if (/jobkorea\.co\.kr$/i.test(u.hostname)) {
    const gno = (u.pathname.match(/GI_Read\/(\d+)/i) || [])[1] || u.searchParams.get("Gno");
    if (gno) out.push(`https://www.jobkorea.co.kr/Recruit/GI_Read_Comt_Ifrm?Gno=${gno}`);
  }
  for (const m of html.matchAll(/<iframe[^>]+src=["']([^"']+)["']/gi)) {
    try {
      const f = new URL(F.decode(m[1]), pageUrl);
      const base = d => d.split(".").slice(-2).join(".");
      if (base(f.hostname) === base(u.hostname) && !/(ads?|banner|map|youtube|login|analytics)/i.test(f.href)) out.push(f.href);
    } catch (e) {}
  }
  return [...new Set(out)].slice(0, 3);
}
const imgCount = h => (String(h).match(/<img[^>]+src=/gi) || []).length;

const meta = F.meta;
function mainText(html) {
  const main = (html.match(/<main[\s\S]*?<\/main>/i) || html.match(/<article[\s\S]*?<\/article>/i) || html.match(/<body[\s\S]*?<\/body>/i) || [html])[0];
  return F.htmlToText(main, {dropNav: true});
}

async function readJob(url) {
  const u = new URL(url);
  try { const k = await knownBoard(u); if (k && k.text.length > 150) return Object.assign(k, {structured: true}); } catch (e) { /* fall back to the page */ }
  const r = await F.fetchText(url, {maxBytes: 3 * 1024 * 1024});
  if (!/html|text/i.test(r.type)) throw new Error("웹 페이지가 아니에요");
  const html = r.text;
  const jp = findJobPosting(html);
  let title = (jp && jp.title) || meta(html, "og:title") || F.titleOf(html);
  let company = (jp && jp.company) || meta(html, "og:site_name");
  if (jp && jp.text && jp.text.length > 300) return {title, company, text: jp.text, structured: true, via: "jsonld"};
  const st = findAppState(html);
  if (st && st.text.length > 150) return {title: st.title || title, company: st.company || company, text: st.text, structured: true, via: "appstate"};
  let text = mainText(html), via = "page", images = imgCount(html);
  // iframes when the page itself has little text
  if (text.replace(/\s/g, "").length < 1200 || /saramin|jobkorea/i.test(u.hostname)) {
    for (const f of detailFrames(html, r.finalUrl)) {
      try {
        const fr = await F.fetchText(f, {maxBytes: 2 * 1024 * 1024, headers: {Referer: r.finalUrl}});
        const ft = F.htmlToText(fr.text, {dropNav: true});
        images += imgCount(fr.text);
        if (ft.replace(/\s/g, "").length > text.replace(/\s/g, "").length * 0.5 && ft.replace(/\s/g, "").length > 200) { text = ft; via = "iframe"; break; }
      } catch (e) {}
    }
  }
  if (jp && jp.text && jp.text.length > text.length * 0.3) text = jp.text + "\n\n" + text;
  const desc = meta(html, "og:description") || meta(html, "description");
  if (desc && !text.includes(desc.slice(0, 40))) text = desc + "\n\n" + text;
  const chars = text.replace(/\s/g, "").length;
  if (chars < 300 && images >= 1) { const e = new Error("이미지로 된 공고 같아요. 글자를 읽을 수 없으니 담당 업무·자격 요건을 직접 붙여넣어 주세요."); e.code = 422; throw e; }
  if (chars < 150) { const e = new Error("이 페이지에서 공고 내용을 거의 찾지 못했어요. 로그인이 필요하거나 내용을 나중에 불러오는 사이트일 수 있어요."); e.code = 422; throw e; }
  return {title, company, text, structured: false, via};
}

/* Keep the parts that matter for competencies first, so long postings are not cut in the middle of requirements. */
const SECTION_RE = /(담당\s*업무|주요\s*업무|업무\s*내용|하는\s*일|자격\s*요건|지원\s*자격|필수|우대|requirements?|qualifications?|responsibilit|what you|who you|preferred|nice to have|minimum|basic qualifications)/i;
function focus(text) {
  text = clean(text);
  if (text.length <= MAX_TEXT) return text;
  const lines = text.split("\n"); const keep = new Set();
  lines.forEach((l, i) => { if (SECTION_RE.test(l) && l.length < 80) for (let k = i; k < Math.min(lines.length, i + 40); k++) keep.add(k); });
  const core = lines.filter((l, i) => keep.has(i)).join("\n");
  return (core.length > 30 ? core + "\n\n---\n\n" + text : text).slice(0, MAX_TEXT);
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({error: "POST only"});
  if (ACCESS_CODE && req.headers["x-access-code"] !== ACCESS_CODE) return res.status(401).json({error: "access_code"});
  let body = req.body; if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const url = String((body && body.url) || "").trim();
  if (!url) return res.status(400).json({error: "링크를 입력해 주세요"});
  try {
    await F.checkUrl(url);
    const out = await readJob(url);
    const text = focus(out.text);
    console.log(JSON.stringify({fetchJd: true, host: new URL(url).hostname, via: out.via, chars: text.length}));
    return res.status(200).json({title: String(out.title || "").slice(0, 120), company: String(out.company || "").slice(0, 80), text, structured: !!out.structured, via: out.via});
  } catch (e) {
    console.error(JSON.stringify({fetchJd: true, error: String(e && e.message)}));
    return res.status(e.code === 422 ? 422 : 502).json({error: String((e && e.message) || "공고를 불러오지 못했어요")});
  }
};
module.exports._test = {findJobPosting, findAppState, detailFrames, htmlToText, focus, checkUrl: F.checkUrl, privateIP: F.privateIP, readJob};
