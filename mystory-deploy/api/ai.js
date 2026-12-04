/* POST /api/ai   body: {task, input}   → JSON in the shape the frontend expects */
const TASKS = require("./_tasks");
const {ACCESS_CODE} = require("./_lib");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({error: "POST only"});
  if (ACCESS_CODE && req.headers["x-access-code"] !== ACCESS_CODE) return res.status(401).json({error: "access_code"});
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = null; } }
  const task = body && body.task;
  if (!task || /^_/.test(task) || typeof TASKS[task] !== "function" || !Object.prototype.hasOwnProperty.call(TASKS, task)) return res.status(400).json({error: "unknown task"});
  if (JSON.stringify(body.input || {}).length > 700000) return res.status(413).json({error: "입력 내용이 너무 길어요"});
  const started = Date.now();
  try {
    const ctx = {lang: body.lang === "en" ? "en" : "ko", profile: body.profile && typeof body.profile === "object" ? body.profile : null};
    const out = await TASKS[task](body.input || {}, ctx);
    console.log(JSON.stringify({task, ms: Date.now() - started, credits: out._credits, tokens: out._tokens}));
    return res.status(200).json(out);
  } catch (e) {
    console.error(JSON.stringify({task, ms: Date.now() - started, error: String(e && e.message)}));
    return res.status(502).json({error: String((e && e.message) || "AI error")});
  }
};
