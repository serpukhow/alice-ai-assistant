import {
  getBearerToken,
  verifyUser,
  requireFamily
} from "../../lib/family/supabase.js";

const MAX_AUDIO_BASE64 = 10 * 1024 * 1024;
const ALLOWED_AUDIO_TYPES = new Set([
  "audio/mp4",
  "audio/webm",
  "audio/ogg",
  "audio/wav",
  "audio/mpeg",
  "audio/mp4;codecs=mp4a.40.2",
  "audio/webm;codecs=opus"
]);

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
    if (!process.env.GEMINI_API_KEY) {
      return res.status(503).json({ error: "Распознавание голоса временно недоступно: не настроен Gemini." });
    }

    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": process.env.GEMINI_API_KEY
        },
        body: JSON.stringify({
          contents: [{
            role: "user",
            parts: [
              {
                text: "Точно расшифруй речь на русском языке. Верни только распознанные слова, без комментариев, кавычек и описания звуков. Сохрани имена и числа настолько точно, насколько возможно."
              },
              { inlineData: { mimeType, data: audioBase64 } }
            ]
          }],
          generationConfig: { temperature: 0, maxOutputTokens: 700 }
        }),
        signal: AbortSignal.timeout(25000)
      }
    );

    const data = await response.json().catch(() => null);
    if (!response.ok) {
      console.error("Family voice transcription provider error:", response.status);
      return res.status(502).json({ error: "Не удалось распознать голос. Попробуй записать ещё раз." });
    }

    const transcript = data?.candidates?.[0]?.content?.parts
      ?.map(part => part.text || "")
      .join("")
      .trim();

    if (!transcript) {
      return res.status(422).json({ error: "Не удалось разобрать речь. Попробуй сказать ещё раз." });
    }
    return res.status(200).json({ transcript });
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
