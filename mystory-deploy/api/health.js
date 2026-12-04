/* GET /api/health          → is the AI server configured? (the frontend uses this to switch from demo AI to real AI)
   GET /api/health?models=1 → list the model ids your key can call (use this to choose FACTCHAT_MODEL)
                              when ACCESS_CODE is set, add &code=YOUR_CODE */
const {BASE, KEY, MODEL, MODEL_FAST, EFFORT, ACCESS_CODE} = require("./_lib");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const q = req.query || {};
  const info = {ok: true, configured: !!KEY, accessCode: !!ACCESS_CODE};
  if (!q.models) return res.status(200).json(info);
  if (ACCESS_CODE && q.code !== ACCESS_CODE) return res.status(401).json({error: "access_code"});
  info.baseUrl = BASE; info.model = MODEL; info.modelFast = MODEL_FAST; info.reasoning = EFFORT;
  try {
    const r = await fetch(BASE + "/models/?type=llm", {headers: {"Authorization": "Bearer " + KEY}});
    const j = await r.json().catch(() => ({}));
    info.gatewayStatus = r.status;
    info.models = Array.isArray(j.data) ? j.data.map(m => m.pricing ? {id: m.id, pricing: m.pricing} : m.id) : j;
  } catch (e) { info.gatewayError = String(e && e.message); }
  return res.status(200).json(info);
};
