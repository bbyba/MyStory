/* Shared helpers for fetching public pages (job postings, papers, READMEs).
   Safety: only public http(s) addresses, no internal/private IPs, every redirect re-checked, size limit, timeout.
   Files starting with "_" are not API routes on Vercel. */
const dns = require("dns").promises;
const net = require("net");

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 MyStoryPrototype/1.1";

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

/* fetchUrl → {buf, type, finalUrl, status, truncated, size}
   o.maxBytes: stop reading after this many bytes (truncated:true)
   o.okStatus: also return (not throw) for these non-2xx statuses */
async function fetchUrl(raw, o = {}) {
  const maxBytes = o.maxBytes || 2 * 1024 * 1024;
  let url = raw;
  for (let hop = 0; hop < 6; hop++) {
    const u = await checkUrl(url);
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), o.timeout || 12000);
    let r;
    try {
      r = await fetch(u.href, {redirect: "manual", signal: ctrl.signal, headers: Object.assign({
        "User-Agent": UA, "Accept": o.accept || "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5", "Accept-Language": "ko,en;q=0.8"}, o.headers || {})});
      if (r.status >= 300 && r.status < 400 && r.headers.get("location")) { url = new URL(r.headers.get("location"), u).href; clearTimeout(timer); continue; }
      if (!r.ok && !(o.okStatus || []).includes(r.status)) {
        const err = new Error(r.status === 403 || r.status === 401 || r.status === 999 ? "이 사이트는 자동으로 불러오는 것을 막고 있어요" : r.status === 404 ? "페이지를 찾을 수 없어요 (404)" : `사이트 오류 (${r.status})`);
        err.status = r.status; throw err;
      }
      const type = r.headers.get("content-type") || "";
      const declared = Number(r.headers.get("content-length") || 0);
      if (o.maxDeclared && declared > o.maxDeclared) { const err = new Error("too_big"); err.tooBig = declared; throw err; }
      const reader = r.body.getReader(); const chunks = []; let size = 0, truncated = false;
      while (true) {
        const {done, value} = await reader.read(); if (done) break;
        size += value.length;
        if (size > maxBytes) { truncated = true; try { reader.cancel(); } catch (e) {} break; }
        chunks.push(value);
      }
      return {buf: Buffer.concat(chunks.map(c => Buffer.from(c))), type, finalUrl: u.href, status: r.status, truncated, size};
    } catch (e) {
      if (e.name === "AbortError") throw new Error("사이트 응답이 너무 느려요");
      if (e.status || e.tooBig || /링크|주소|사용할 수/.test(e.message)) throw e;
      throw new Error("사이트에 연결하지 못했어요");
    } finally { clearTimeout(timer); }
  }
  throw new Error("이동이 너무 많은 링크예요");
}
async function fetchText(url, o) { const r = await fetchUrl(url, o); return Object.assign(r, {text: r.buf.toString("utf8")}); }

const ENT = {amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", middot: "·", bull: "•", hellip: "…", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", times: "×", minus: "−", plusmn: "±", deg: "°"};
const decode = s => String(s || "").replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
  if (e[0] === "#") { const c = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(c); } catch (x) { return m; } }
  return ENT[e.toLowerCase()] ?? m;
});
/* HTML → readable text. Headings become "## Heading" lines so section structure survives. */
function htmlToText(h, o = {}) {
  let s = String(h || "")
    .replace(/<(script|style|noscript|svg|iframe|template|button|select)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  if (o.math) s = s.replace(/<math[^>]*\balttext="([^"]*)"[\s\S]*?<\/math>/gi, (m, a) => " " + a + " ").replace(/<math[\s\S]*?<\/math>/gi, " ");
  if (o.dropNav) s = s.replace(/<(nav|header|footer|aside)[\s\S]*?<\/\1>/gi, " ");
  s = s.replace(/<h([1-4])[^>]*>([\s\S]*?)<\/h\1>/gi, (m, l, t) => "\n\n## " + t.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() + "\n")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<\/t[dh]>/gi, " | ")
    .replace(/<\s*(br|\/p|\/div|\/li|\/tr|\/section|\/article|\/ul|\/ol|\/figcaption|\/caption|\/dd|\/dt|\/table)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decode(s).replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{2,}(?=- )/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
const meta = (html, name) => {
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`, "i");
  const m = html.match(re1) || html.match(re2); return m ? decode(m[1]).trim() : "";
};
const titleOf = html => htmlToText((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");

/* Long text → pseudo-pages of ~size chars, split at paragraph breaks (for non-PDF documents). */
function toPages(text, size = 3500) {
  const paras = String(text || "").split(/\n{2,}/); const pages = []; let cur = "";
  for (const p of paras) {
    if (cur && cur.length + p.length > size) { pages.push(cur); cur = ""; }
    if (p.length > size * 1.5) { for (let i = 0; i < p.length; i += size) pages.push(p.slice(i, i + size)); continue; }
    cur += (cur ? "\n\n" : "") + p;
  }
  if (cur.trim()) pages.push(cur);
  return pages.map((t, i) => ({n: i + 1, text: t}));
}

/* PDF bytes → pages (server side, via unpdf = pdf.js built for serverless) */
async function pdfPages(buf, maxPages = 200) {
  const {getDocumentProxy, extractText} = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const n = Math.min(pdf.numPages, maxPages);
  const pages = [];
  for (let i = 1; i <= n; i++) {
    const tc = await (await pdf.getPage(i)).getTextContent();
    pages.push({n: i, text: tc.items.map(it => (it.str || "") + (it.hasEOL ? "\n" : " ")).join("").replace(/[ \t]+/g, " ")});
  }
  const total = pdf.numPages;
  try { await pdf.destroy(); } catch (e) {}
  if (!extractText) throw new Error("pdf reader missing");
  return {pages, total};
}

module.exports = {UA, privateIP, checkUrl, fetchUrl, fetchText, decode, htmlToText, meta, titleOf, toPages, pdfPages};
