import {
  getBearerToken,
  verifyUser,
  requireFamily
} from "../../lib/family/supabase.js";

const MAX_AUDIO_BASE64 = 4 * 1024 * 1024;
const ALLOWED_AUDIO_TYPES = new Set([
  "audio/mp4",
  "audio/webm",
  "audio/ogg",
  "audio/wav",
  "audio/mpeg",
  "audio/mp4;codecs=mp4a.40.2",
  "audio/webm;codecs=opus"
]);

const CLOUDFLARE_MODEL = "@cf/openai/whisper-large-v3-turbo";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const token = getBearerToken(req);
    const user = await verifyUser(token);
    await requireFamily(token, user.id);

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const audioBase64 = String(body.audioBase64 || "");
    const mimeType = String(body.mimeType || "audio/mp4").split(";")[0].toLowerCase();

    if (!audioBase64 || audioBase64.length > MAX_AUDIO_BASE64 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(audioBase64)) {
      return res.status(400).json({ error: "Запись пустая или слишком большая. Запиши короткое сообщение." });
    }
    if (!ALLOWED_AUDIO_TYPES.has(mimeType) &&
        ![...ALLOWED_AUDIO_TYPES].some(type => type.startsWith(mimeType + ";"))) {
      return res.status(415).json({ error: "Формат записи не поддерживается. Попробуй ещё раз." });
    }

    const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
    const apiToken = String(process.env.CLOUDFLARE_AI_TOKEN || "").trim();
    if (!accountId || !apiToken) {
      return res.status(503).json({
        error: "Распознавание голоса временно недоступно: Cloudflare не настроен."
      });
    }

    const endpoint = "https://api.cloudflare.com/client/v4/accounts/" +
      encodeURIComponent(accountId) + "/ai/run/" + CLOUDFLARE_MODEL;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + apiToken,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        audio: audioBase64,
        task: "transcribe",
        language: "ru",
        vad_filter: true,
        initial_prompt: "Русская речь. Точно сохраняй имена, названия и числа. Верни только распознанный текст."
      }),
      signal: AbortSignal.timeout(25000)
    });

    const data = await response.json().catch(() => null);
    if (!response.ok || data?.success === false) {
      console.error("Cloudflare voice transcription failed:", response.status);
      return res.status(502).json({
        error: "Не удалось распознать голос. Попробуй записать ещё раз."
      });
    }

    const transcript = String(data?.result?.text || data?.result?.transcription || "").trim();
    if (!transcript) {
      return res.status(422).json({ error: "Не удалось разобрать речь. Попробуй сказать ещё раз." });
    }
    return res.status(200).json({ transcript, provider: "cloudflare", model: CLOUDFLARE_MODEL });
  } catch (error) {
    const status = Number(error?.statusCode) || 500;
    console.error("Family transcription failed:", error?.name || "Error");
    return res.status(status).json({
      error: status === 401
        ? "Сессия истекла. Войди снова."
        : status === 403
          ? "У этого профиля нет доступа к семье."
          : "Не удалось обработать голосовое сообщение. Попробуй ещё раз."
    });
  }
}
