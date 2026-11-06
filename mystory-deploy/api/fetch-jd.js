/* POST /api/fetch-jd  {url}  → {title, company, text}
   Fetches a public job-posting page and extracts the posting text.
   Uses the JobPosting structured data when the site provides it, otherwise the page text.
   Safety: only public http(s) addresses, no internal/private IPs, redirects re-checked, size limit. */
const dns = require("dns").promises;
const net = require("net");
const {ACCESS_CODE} = require("./_lib");

const MAX_BYTES = 2 * 1024 * 1024;

function privateIP(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") || v.startsWith("::ffff:") && privateIP(v.slice(7));
}
async function checkUrl(raw) {
  let u; try { u = new URL(raw); } catch (e) { throw new Error("링크 형식이 올바르지 않아요"); }
  if (!/^https?:$/.test(u.protocol)) throw new Error("http 또는 https 링크만 사용할 수 있어요");
  if (u.username || u.password) throw new Error("이 링크는 사용할 수 없어요");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) throw new Error("이 링크는 사용할 수 없어요");
  const addrs = net.isIP(host) ? [{address: host}] : await dns.lookup(host, {all: true}).catch(() => { throw new Error("사이트 주소를 찾을 수 없어요"); });
  if (!addrs.length || addrs.some(a => privateIP(a.address))) throw new Error("이 링크는 사용할 수 없어요");
  return u;
}
async function fetchPage(raw) {
  let url = raw;
  for (let hop = 0; hop < 4; hop++) {
    const u = await checkUrl(url);
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 10000);
    let r;
    try {
      r = await fetch(u.href, {redirect: "manual", signal: ctrl.signal, headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MyStoryPrototype/1.0; +class project)",
        "Accept": "text/html,application/xhtml+xml", "Accept-Language": "ko,en;q=0.8"}});
    } catch (e) { throw new Error(e.name === "AbortError" ? "사이트 응답이 너무 느려요" : "사이트에 연결하지 못했어요"); }
    finally { clearTimeout(timer); }
    if (r.status >= 300 && r.status < 400 && r.headers.get("location")) { url = new URL(r.headers.get("location"), u).href; continue; }
    if (!r.ok) throw new Error(r.status === 403 || r.status === 401 ? "이 사이트는 자동으로 불러오는 것을 막고 있어요" : `사이트 오류 (${r.status})`);
    const type = r.headers.get("content-type") || "";
    if (!/html|text/i.test(type)) throw new Error("웹 페이지가 아니에요");
    const reader = r.body.getReader(); const chunks = []; let size = 0;
    while (true) { const {done, value} = await reader.read(); if (done) break; size += value.length; if (size > MAX_BYTES) { reader.cancel(); break; } chunks.push(value); }
    return {html: Buffer.concat(chunks.map(c => Buffer.from(c))).toString("utf8"), finalUrl: u.href};
  }
  throw new Error("이동이 너무 많은 링크예요");
}

const ENT = {amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", middot: "·", bull: "•", hellip: "…", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“"};
const decode = s => String(s || "").replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENT[e.toLowerCase()] ?? m));
function htmlToText(h) {
  return decode(String(h || "")
    .replace(/<(script|style|noscript|svg|iframe|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<\s*(br|\/p|\/div|\/li|\/h\d|\/tr|\/section|\/article|\/ul)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{2,}(?=- )/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
function findJobPosting(html) {
  const blocks = html.match(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi) || [];
  for (const b of blocks) {
    let data; try { data = JSON.parse(b.replace(/^<script[^>]*>|<\/script>$/gi, "").trim()); } catch (e) { continue; }
    const items = [].concat(data, data && data["@graph"] || []).flat();
    const jp = items.find(x => x && (x["@type"] === "JobPosting" || [].concat(x["@type"]).includes("JobPosting")));
    if (jp) return {
      title: htmlToText(jp.title || ""),
      company: htmlToText((jp.hiringOrganization && (jp.hiringOrganization.name || jp.hiringOrganization)) || ""),
      text: htmlToText([jp.description, jp.qualifications, jp.responsibilities, jp.skills, jp.experienceRequirements].filter(x => typeof x === "string").join("\n\n"))
    };
  }
  return null;
}
const meta = (html, name) => { const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']`, "i")) || html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`, "i")); return m ? decode(m[1]).trim() : ""; };

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({error: "POST only"});
  if (ACCESS_CODE && req.headers["x-access-code"] !== ACCESS_CODE) return res.status(401).json({error: "access_code"});
  let body = req.body; if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const url = String((body && body.url) || "").trim();
  if (!url) return res.status(400).json({error: "링크를 입력해 주세요"});
  try {
    const {html} = await fetchPage(url);
    const jp = findJobPosting(html);
    let title = (jp && jp.title) || meta(html, "og:title") || htmlToText((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
    let company = (jp && jp.company) || meta(html, "og:site_name");
    let text = jp && jp.text && jp.text.length > 150 ? jp.text : "";
    if (!text) {
      const main = (html.match(/<main[\s\S]*?<\/main>/i) || html.match(/<article[\s\S]*?<\/article>/i) || html.match(/<body[\s\S]*?<\/body>/i) || [html])[0];
      text = htmlToText(main);
      const desc = meta(html, "og:description") || meta(html, "description");
      if (desc && !text.includes(desc.slice(0, 40))) text = desc + "\n\n" + text;
    }
    text = text.slice(0, 8000);
    if (text.replace(/\s/g, "").length < 150) return res.status(422).json({error: "이 페이지에서 공고 내용을 거의 찾지 못했어요. 로그인이 필요하거나 내용을 나중에 불러오는 사이트일 수 있어요."});
    console.log(JSON.stringify({fetchJd: true, host: new URL(url).hostname, structured: !!(jp && jp.text), chars: text.length}));
    return res.status(200).json({title: title.slice(0, 120), company: company.slice(0, 80), text, structured: !!(jp && jp.text)});
  } catch (e) {
    console.error(JSON.stringify({fetchJd: true, error: String(e && e.message)}));
    return res.status(502).json({error: String((e && e.message) || "공고를 불러오지 못했어요")});
  }
};
module.exports._test = {findJobPosting, htmlToText, checkUrl, privateIP};
