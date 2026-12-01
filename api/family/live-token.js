import {
  getBearerToken,
  verifyUser,
  requireFamily,
  supabaseUserRequest
} from "../../lib/family/supabase.js";
import { resolveAgent } from "../../lib/family/agents.js";

const MODEL = "models/gemini-3.8-live";

function errorStatus(error) {
  const status = Number(error?.statusCode);
  return status === 401 || status === 403 || status === 503 ? status : 500;
}

async function loadConversation(token, userId, familyId, id) {
  const params = new URLSearchParams({
    select: "id,family_id,user_id,title,mode,category,updated_at",
    id: "eq." + id,
    user_id: "eq." + userId,
    family_id: "eq." + familyId,
    limit: "1"
  });
  const rows = await supabaseUserRequest(
    "family_conversations?" + params.toString(),
    token,
    { method: "GET" }
  );
  return Array.isArray(rows) ? rows[0] || null : null;
}

async function loadMessages(token, conversationId) {
  const params = new URLSearchParams({
    select: "role,content,created_at",
    conversation_id: "eq." + conversationId,
    order: "created_at.desc",
    limit: "12"
  });
  const rows = await supabaseUserRequest(
    "family_messages?" + params.toString(),
    token,
    { method: "GET" }
  );
  return Array.isArray(rows) ? rows.reverse() : [];
}

async function loadMemories(token, familyId) {
  const params = new URLSearchParams({
    select: "content,category,visibility,importance",
    family_id: "eq." + familyId,
    order: "importance.desc,updated_at.desc",
    limit: "20"
  });
  const rows = await supabaseUserRequest(
    "family_memories?" + params.toString(),
    token,
    { method: "GET" }
  );
  return Array.isArray(rows) ? rows : [];
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (process.env.FAMILY_GEMINI_LIVE_ENABLED !== "true") {
    return res.status(503).json({
      error: "Непрерывный голосовой диалог пока выключен."
    });
  }
  if (!process.env.GEMINI_API_KEY) {
    return res.status(503).json({
      error: "Голосовой сервис временно не настроен."
    });
  }

  try {
    const accessToken = getBearerToken(req);
    const user = await verifyUser(accessToken);
    const member = await requireFamily(accessToken, user.id);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const category = body.category === "work" ? "work" : "personal";
    const mode = ["auto", "general", "tutor", "planner"].includes(body.mode)
      ? body.mode
      : "auto";

    let conversation = null;
    const requestedId = String(body.conversationId || "").trim();
    if (requestedId) {
      conversation = await loadConversation(
        accessToken, user.id, member.family_id, requestedId
      );
      if (!conversation) {
        return res.status(404).json({ error: "Диалог не найден или у тебя нет к нему доступа." });
      }
      if (conversation.category && conversation.category !== category) {
        return res.status(409).json({ error: "Диалог находится в другом разделе." });
      }
    } else {
      const created = await supabaseUserRequest(
        "family_conversations?select=id,family_id,user_id,title,mode,category,updated_at",
        accessToken,
        {
          method: "POST",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({
            family_id: member.family_id,
            user_id: user.id,
            title: "Голосовой разговор",
            mode,
            category
          })
        }
      );
      conversation = Array.isArray(created) ? created[0] : null;
      if (!conversation?.id) throw new Error("Could not create voice conversation");
    }

    const [messages, memories] = await Promise.all([
      loadMessages(accessToken, conversation.id),
      loadMemories(accessToken, member.family_id)
    ]);
    const agent = resolveAgent(mode === "auto" ? conversation.mode : mode, "Голосовой разговор");
    const privateMemory = memories
      .filter(item => item.visibility === "private")
      .map(item => "- " + item.content);
    const sharedMemory = memories
      .filter(item => item.visibility === "shared")
      .map(item => "- " + item.content);
    const history = messages.map(item =>
      (item.role === "assistant" ? "Помощник: " : "Пользователь: ") + item.content
    );

    const systemInstruction = [
      agent.system,
      "Ты — голосовой семейный помощник. Отвечай естественно и по-русски, если пользователь не попросил другой язык.",
      "Текущий собеседник: " + (member.display_name || "участник семьи") + ".",
      "Роль в семье: " + (member.role || "участник") + ".",
      "Пользуйся личными воспоминаниями только для текущего собеседника. Общую семейную память можно использовать в беседах всех членов семьи.",
      "Не раскрывай содержимое чужих личных бесед или личной памяти. Не утверждай, что знаешь то, чего нет в контексте.",
      "Личная память текущего собеседника:\n" + (privateMemory.join("\n") || "Пока нет сохранённых личных фактов."),
      "Общая семейная память:\n" + (sharedMemory.join("\n") || "Пока нет общих семейных фактов."),
      "Последние реплики этого диалога:\n" + (history.join("\n") || "Это начало нового разговора.")
    ].join("\n\n");

    const now = Date.now();
    const expireTime = new Date(now + 30 * 60 * 1000).toISOString();
    const newSessionExpireTime = new Date(now + 60 * 1000).toISOString();
    const config = {
      responseModalities: ["AUDIO"],
      systemInstruction: { parts: [{ text: systemInstruction }] },
      inputAudioTranscription: { languageCodes: ["ru-RU"] },
      outputAudioTranscription: {},
      sessionResumption: {},
      contextWindowCompression: { slidingWindow: {} },
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: "Aoede" }
        }
      }
    };

    const tokenResponse = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/auth_tokens",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": process.env.GEMINI_API_KEY
        },
        body: JSON.stringify({
          uses: 1,
          expireTime,
          newSessionExpireTime,
          liveConnectConstraints: {
            model: MODEL,
            config
          }
        }),
        signal: AbortSignal.timeout(10000)
      }
    );
    const tokenData = await tokenResponse.json().catch(() => null);
    if (!tokenResponse.ok || !tokenData?.name) {
      console.error("Gemini Live token provisioning failed:", tokenResponse.status);
      return res.status(502).json({
        error: "Не удалось открыть защищённый голосовой сеанс. Попробуй позже."
      });
    }

    return res.status(200).json({
      token: tokenData.name,
      expiresAt: expireTime,
      model: MODEL,
      conversationId: conversation.id,
      systemInstruction
    });
  } catch (error) {
    const status = errorStatus(error);
    console.error("Family Live token error:", error?.name || "Error");
    return res.status(status).json({
      error: status === 401
        ? "Сессия истекла. Войди снова."
        : status === 403
          ? "У этого профиля нет доступа к семье."
          : "Не удалось подготовить голосовой сеанс. Попробуй ещё раз."
    });
  }
}
