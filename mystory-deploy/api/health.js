/* GET /api/health          → is the AI server configured? (the frontend uses this to switch from demo AI to real AI)
   GET /api/health?models=1 → which model the app uses + the model ids your key can call
                              when ACCESS_CODE is set, add &code=YOUR_CODE (the tester code, not the API key) */
const {PROVIDER, BASE, KEY, MODEL, MODEL_FAST, EFFORT, ACCESS_CODE, resolveModel, listModels} = require("./_lib");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const q = req.query || {};
  const info = {ok: true, configured: !!KEY, accessCode: !!ACCESS_CODE, provider: PROVIDER};
  if (!q.models) return res.status(200).json(info);
  if (ACCESS_CODE && q.code !== ACCESS_CODE) return res.status(401).json({error: "access_code"});
  info.baseUrl = BASE; info.modelSetting = MODEL || "(empty → picked automatically)"; info.modelFast = MODEL_FAST || "(same as main)"; info.reasoning = EFFORT;
  try {
    info.modelInUse = await resolveModel();
    const {status, data, raw} = await listModels();
    info.gatewayStatus = status;
    info.models = data.length ? data.map(m => m.pricing ? {id: m.id, name: m.name, pricing: m.pricing} : (m.name && m.name !== m.id ? {id: m.id, name: m.name} : m.id)) : raw;
    if (PROVIDER === "openai") info.models = (Array.isArray(info.models) ? info.models : []).filter(id => /^(gpt|o\d)/.test(String(id.id || id)));
  } catch (e) { info.gatewayError = String(e && e.message); }
  return res.status(200).json(info);
};
