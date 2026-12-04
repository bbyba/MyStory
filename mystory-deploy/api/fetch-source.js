/* POST /api/fetch-source  {url}  → {kind:"pdf"|"github", name, title, pages:[{n,text}], via, format, note?, totalPages?}
   Reads a research source from a public link so the user does not have to download and re-upload it.
   - arXiv (abs/pdf/html links): the arXiv HTML full text (sections kept), else the PDF
   - GitHub repository: README (+ the file if the link points to a .md file)
   - Google Drive file share link: the PDF behind it (public files only)
   - Any page with citation_pdf_url (ACL Anthology, OpenReview, PMLR, many journals): that PDF
   - Direct PDF link: the PDF
   - Otherwise: the page text, or the abstract from the page's metadata
   PDFs are read on the server (unpdf), so the browser never downloads large files. */
const {ACCESS_CODE} = require("./_lib");
const F = require("./_fetch");

const PDF_MAX = 40 * 1024 * 1024;
const PDF_ACCEPT = "application/pdf,*/*;q=0.8";

async function readPdfUrl(url) {
  let r;
  try { r = await F.fetchUrl(url, {accept: PDF_ACCEPT, maxBytes: PDF_MAX, maxDeclared: PDF_MAX, timeout: 20000}); }
  catch (e) { if (e.tooBig) throw new Error(`PDF가 너무 커요 (${Math.round(e.tooBig / 1048576)}MB). 파일을 내려받아 직접 올려 주세요.`); throw e; }
  if (r.truncated) throw new Error("PDF가 너무 커요 (40MB 초과). 파일을 내려받아 직접 올려 주세요.");
  if (!/pdf/i.test(r.type) && r.buf.slice(0, 5).toString() !== "%PDF-") return null;
  let out;
  try { out = await F.pdfPages(r.buf, 200); }
  catch (e) { if (/password/i.test(String(e && e.name) + String(e && e.message))) throw new Error("암호가 걸린 PDF예요."); throw new Error("PDF를 읽지 못했어요. 파일을 내려받아 직접 올려 주세요."); }
  return Object.assign(out, {finalUrl: r.finalUrl});
}
const textLen = pages => pages.reduce((x, p) => x + p.text.replace(/\s/g, "").length, 0);
const fname = u => decodeURIComponent((new URL(u).pathname.split("/").filter(Boolean).pop() || "document.pdf")).slice(0, 80);

/* ---- arXiv ---- */
function arxivId(u) {
  if (!/(^|\.)arxiv\.org$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/(?:abs|pdf|html|format)\/([a-z\-.]+\/\d{7}|\d{4}\.\d{4,5})(v\d+)?/i);
  return m ? m[1] + (m[2] || "") : null;
}
function arxivHtmlText(html) {
  // LaTeXML output: keep the article, drop the bibliography and navigation, keep math as its TeX alt text
  let body = (html.match(/<article[\s\S]*<\/article>/i) || [html])[0];
  body = body.replace(/<section[^>]*class="[^"]*ltx_bibliography[\s\S]*?<\/section>/gi, " ")
    .replace(/<(div|nav)[^>]*class="[^"]*(ltx_page_footer|ltx_page_header|ltx_TOC|package-alerts)[^"]*"[\s\S]*?<\/\1>/gi, " ")
    .replace(/<span[^>]*class="[^"]*ltx_note_outer[\s\S]*?<\/span>\s*<\/span>/gi, " ");
  return F.htmlToText(body, {math: true}).replace(/\n## (References|Bibliography)\n[\s\S]*$/i, "");
}
async function readArxiv(id) {
  const name = "arXiv:" + id;
  // 1) arXiv HTML (most papers since late 2023) → 2) ar5iv (older papers) → 3) PDF
  for (const url of [`https://arxiv.org/html/${id}`, `https://ar5iv.labs.arxiv.org/html/${id}`]) {
    try {
      const r = await F.fetchText(url, {maxBytes: 8 * 1024 * 1024, timeout: 15000});
      if (!/ltx_document|ltx_page_main/.test(r.text)) continue;
      if (/arxiv\.org\/abs\//.test(r.finalUrl)) continue;   // ar5iv redirects to abs when it has no HTML
      const text = arxivHtmlText(r.text);
      if (text.replace(/\s/g, "").length < 2000) continue;
      const title = F.titleOf(r.text).replace(/\s*[-|–]\s*(arXiv|ar5iv).*$/i, "").replace(/^\[[^\]]+\]\s*/, "");
      return {kind: "pdf", format: "html", via: "arxiv-html", name, title, pages: F.toPages(text)};
    } catch (e) { /* try the next form */ }
  }
  const pdf = await readPdfUrl(`https://arxiv.org/pdf/${id}`);
  if (!pdf) throw new Error("arXiv에서 논문을 불러오지 못했어요.");
  return {kind: "pdf", format: "pdf", via: "arxiv-pdf", name: name + ".pdf", title: "", pages: pdf.pages, totalPages: pdf.total};
}

/* ---- GitHub ---- */
function cleanMarkdown(md) {
  return String(md || "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")                    // images / badges
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, " ")
    .replace(/<img[^>]*>/gi, " ")
    .replace(/<\/?(p|div|a|picture|source|br|details|summary|sup|sub|b|i|em|strong|span|center)[^>]*>/gi, " ")
    .replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, "$1")              // links → text
    .replace(/^#{1,6}\s*/gm, "## ")
    .replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}
async function readGithub(u) {
  const [owner, repo, kind, branch, ...rest] = u.pathname.split("/").filter(Boolean);
  if (!owner || !repo) throw new Error("저장소 주소를 확인해 주세요 (https://github.com/사용자/저장소).");
  const r0 = repo.replace(/\.git$/, "");
  const name = `https://github.com/${owner}/${r0}`;
  const tries = [];
  if ((kind === "blob" || kind === "tree") && branch) {
    if (kind === "blob" && rest.length) tries.push(`https://raw.githubusercontent.com/${owner}/${r0}/${branch}/${rest.join("/")}`);
    const dir = kind === "tree" ? rest.join("/") : rest.slice(0, -1).join("/");
    for (const f of ["README.md", "readme.md", "README.rst", "README"]) tries.push(`https://raw.githubusercontent.com/${owner}/${r0}/${branch}/${dir ? dir + "/" : ""}${f}`);
  }
  for (const f of ["README.md", "readme.md", "Readme.md", "README.rst", "README.txt", "README", "docs/README.md"]) tries.push(`https://raw.githubusercontent.com/${owner}/${r0}/HEAD/${f}`);
  const parts = [];
  for (const t of [...new Set(tries)]) {
    try {
      const r = await F.fetchText(t, {accept: "text/plain,*/*", maxBytes: 600 * 1024, okStatus: [404]});
      if (r.status === 404 || !r.text.trim()) continue;
      parts.push(cleanMarkdown(r.text));
      if (parts.join("").length > 4000 || parts.length >= 2) break;
    } catch (e) { if (/막고|연결|느려/.test(e.message) && !parts.length) throw e; }
  }
  if (!parts.length) throw new Error("README를 찾지 못했어요. 공개 저장소인지 확인하거나 README 내용을 붙여넣어 주세요.");
  const text = parts.join("\n\n").slice(0, 60000);
  return {kind: "github", format: "markdown", via: "github-readme", name, title: `${owner}/${r0}`, pages: [{n: 1, text}]};
}

/* ---- Google Drive ---- */
function driveId(u) {
  if (!/(^|\.)(drive|docs)\.google\.com$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/\/(?:file\/d|document\/d|presentation\/d)\/([\w-]{20,})/) || [null, u.searchParams.get("id")];
  return m[1] ? {id: m[1], doc: /\/document\/d\//.test(u.pathname), slides: /\/presentation\/d\//.test(u.pathname)} : null;
}

/* ---- generic page ---- */
async function readPage(url) {
  const r = await F.fetchUrl(url, {maxBytes: 3 * 1024 * 1024, timeout: 15000});
  if (/pdf/i.test(r.type) || r.buf.slice(0, 5).toString() === "%PDF-") {
    const pdf = await readPdfUrl(url);
    return {kind: "pdf", format: "pdf", via: "pdf", name: fname(r.finalUrl), title: "", pages: pdf.pages, totalPages: pdf.total};
  }
  if (!/html|text|xml/i.test(r.type)) throw new Error("PDF나 웹 페이지가 아니에요. 파일을 직접 올려 주세요.");
  const html = r.buf.toString("utf8");
  const title = F.meta(html, "citation_title") || F.meta(html, "og:title") || F.titleOf(html);
  // scholarly pages (ACL Anthology, OpenReview, PMLR, Springer, IEEE, …) announce the PDF here
  let pdfUrl = F.meta(html, "citation_pdf_url");
  if (!pdfUrl) { const m = html.match(/<link[^>]+type=["']application\/pdf["'][^>]*href=["']([^"']+)["']/i); if (m) pdfUrl = F.decode(m[1]); }
  let pdfErr = "";
  if (pdfUrl) {
    try {
      const abs = new URL(pdfUrl, r.finalUrl).href;
      const pdf = await readPdfUrl(abs);
      if (pdf && textLen(pdf.pages) > 500) return {kind: "pdf", format: "pdf", via: "citation_pdf", name: fname(abs), title, pages: pdf.pages, totalPages: pdf.total};
    } catch (e) { pdfErr = e.message; }
  }
  const abstract = F.meta(html, "citation_abstract") || F.meta(html, "dc.description") || F.meta(html, "DC.Description") || F.meta(html, "description") || F.meta(html, "og:description");
  const main = (html.match(/<article[\s\S]*?<\/article>/i) || html.match(/<main[\s\S]*?<\/main>/i) || html.match(/<body[\s\S]*?<\/body>/i) || [html])[0];
  const body = F.htmlToText(main, {dropNav: true, math: true});
  const host = new URL(r.finalUrl).hostname;
  if (body.replace(/\s/g, "").length > 3000) {
    return {kind: "pdf", format: "html", via: "page", name: host + new URL(r.finalUrl).pathname.slice(0, 60), title, pages: F.toPages(body)};
  }
  if (abstract && abstract.length > 150) {
    return {kind: "pdf", format: "html", via: "abstract", name: host, title, pages: [{n: 1, text: (title ? title + "\n\n" : "") + "Abstract\n" + abstract}],
      note: "본문 대신 초록만 불러왔어요" + (pdfErr ? ` (${pdfErr})` : "") + ". 실험 세부 정보까지 쓰려면 PDF 파일을 직접 올려 주세요."};
  }
  throw new Error(pdfErr || "이 페이지에서 논문 본문을 찾지 못했어요. 로그인이 필요한 사이트일 수 있어요. PDF 파일을 직접 올려 주세요.");
}

async function readSource(raw) {
  let u; try { u = new URL(raw.trim()); } catch (e) { throw new Error("링크 형식이 올바르지 않아요"); }
  if (/^(www\.)?github\.com$/i.test(u.hostname)) return readGithub(u);
  const ax = arxivId(u); if (ax) return readArxiv(ax);
  const dv = driveId(u);
  if (dv) {
    const url = dv.doc ? `https://docs.google.com/document/d/${dv.id}/export?format=pdf` : dv.slides ? `https://docs.google.com/presentation/d/${dv.id}/export/pdf` : `https://drive.google.com/uc?export=download&id=${dv.id}`;
    let pdf;
    try { pdf = await readPdfUrl(url); } catch (e) { throw new Error(/막고|404/.test(e.message) ? "공개되지 않은 Drive 파일이에요. '링크가 있는 모든 사용자'로 공유하거나 파일을 직접 올려 주세요." : e.message); }
    if (!pdf) throw new Error("Drive 파일을 열지 못했어요. '링크가 있는 모든 사용자'로 공유됐는지 확인하거나 파일을 직접 올려 주세요.");
    return {kind: "pdf", format: "pdf", via: "drive", name: "Google Drive 문서", title: "", pages: pdf.pages, totalPages: pdf.total};
  }
  if (/(^|\.)doi\.org$/i.test(u.hostname) || /^10\.\d{4,}\//.test(raw.trim())) return readPage(/^10\./.test(raw.trim()) ? "https://doi.org/" + raw.trim() : u.href);
  if (/(^|\.)openreview\.net$/i.test(u.hostname) && u.searchParams.get("id") && /forum/.test(u.pathname)) {
    try { const pdf = await readPdfUrl(`https://openreview.net/pdf?id=${u.searchParams.get("id")}`); if (pdf) return {kind: "pdf", format: "pdf", via: "openreview", name: "openreview-" + u.searchParams.get("id") + ".pdf", title: "", pages: pdf.pages, totalPages: pdf.total}; } catch (e) {}
  }
  if (/(^|\.)aclanthology\.org$/i.test(u.hostname) && !/\.pdf$/i.test(u.pathname)) {
    try { const pdf = await readPdfUrl(`https://aclanthology.org${u.pathname.replace(/\/$/, "")}.pdf`); if (pdf) return {kind: "pdf", format: "pdf", via: "acl", name: u.pathname.replace(/\//g, "") + ".pdf", title: "", pages: pdf.pages, totalPages: pdf.total}; } catch (e) {}
  }
  return readPage(u.href);
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({error: "POST only"});
  if (ACCESS_CODE && req.headers["x-access-code"] !== ACCESS_CODE) return res.status(401).json({error: "access_code"});
  let body = req.body; if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const url = String((body && body.url) || "").trim();
  if (!url) return res.status(400).json({error: "링크를 입력해 주세요"});
  const started = Date.now();
  try {
    const out = await readSource(url);
    out.pages = out.pages.map(p => ({n: p.n, text: String(p.text).slice(0, 12000)}));
    if (textLen(out.pages) < 200) return res.status(422).json({error: "글자를 거의 읽지 못했어요. 스캔한(이미지) PDF일 수 있어요. 경험을 직접 입력해 주세요."});
    console.log(JSON.stringify({fetchSource: true, via: out.via, host: (() => { try { return new URL(url).hostname; } catch (e) { return ""; } })(), pages: out.pages.length, chars: textLen(out.pages), ms: Date.now() - started}));
    return res.status(200).json(out);
  } catch (e) {
    console.error(JSON.stringify({fetchSource: true, error: String(e && e.message), ms: Date.now() - started}));
    return res.status(502).json({error: String((e && e.message) || "자료를 불러오지 못했어요")});
  }
};
module.exports._test = {arxivId, arxivHtmlText, cleanMarkdown, driveId, readSource};
