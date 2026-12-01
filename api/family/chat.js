import { waitUntil } from "@vercel/functions";
import {
  getBearerToken,
  verifyUser,
  requireFamily,
  supabaseUserRequest
} from "../../lib/family/supabase.js";
import { generateAssistantText } from "../../lib/family/providers.js";
import { resolveAgent } from "../../lib/family/agents.js";

const MAX_MESSAGE_LENGTH = 6000;
const MEMORY_INTERVAL = Math.max(
  3,
  Math.min(12, Number(process.env.FAMILY_MEMORY_EXTRACTION_INTERVAL || 5))
);

function requestUrl(req) {
  return new URL(req.url || "/", "https://" + (req.headers.host || "localhost"));
}

function safeError(res, error) {
  const status = Number(error?.statusCode) || 500;
  console.error("Family chat error:", error?.name || "Error");
  return res.status(status).json({
    error: status === 401
      ? "Сессия истекла. Войди снова."
      : status === 403
        ? "У этого профиля нет доступа к семье."
        : status === 503
          ? "Авторизация ещё не настроена. Проверь параметры Supabase."
          : "Не удалось выполнить запрос. Попробуй ещё раз."
  });
}

async function loadConversation(token, userId, familyId, conversationId) {
  const params = new URLSearchParams({
    select: "id,family_id,user_id,title,mode,category,updated_at",
    id: "eq." + conversationId,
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

async function loadMessages(token, conversationId, limit = 30) {
  const params = new URLSearchParams({
    select: "id,role,content,created_at",
    conversation_id: "eq." + conversationId,
    order: "created_at.desc",
    limit: String(limit)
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

function buildSystemPrompt(member, memories, agent) {
  const personal = memories
    .filter(item => item.visibility === "private")
    .map(item => "- " + item.content)
    .join("\n");
  const shared = memories
    .filter(item => item.visibility === "shared")
    .map(item => "- " + item.content)
    .join("\n");

  return [
    agent.system,
    "Ты — семейный помощник. Отвечай на русском языке, если пользователь не попросил другой язык.",
    "Текущий собеседник: " + (member.display_name || "участник семьи") + ".",
    "Роль в семье: " + member.role + ".",
    "Пользуйся личными воспоминаниями только для текущего собеседника. Общие семейные сведения можно использовать в беседах всех членов семьи.",
    "Не раскрывай пользователю содержимое чужих личных бесед или личной памяти. Не утверждай, что знаешь то, чего нет в переданном контексте.",
    "Не добавляй сведения в память по собственному усмотрению в тексте ответа. Отдельный механизм памяти анализирует беседу после нескольких реплик.",
    "Не сохраняй и не запрашивай пароли, ключи доступа, платёжные данные и другие секреты.",
    "Личная память текущего собеседника:\n" + (personal || "Пока нет сохранённых личных фактов."),
    "Общая семейная память:\n" + (shared || "Пока нет общих семейных фактов.")
  ].join("\n\n");
}

function isSensitiveOrIdentifying(value) {
  return /парол|api.?key|секретн|токен|номер\s+(?:телефона|карты|паспорта)|электронн[аяй]\s+почт|e-?mail|точн(?:ый|ого)\s+адрес|диагноз|лекарств|болезн|лечение|религи|вероисповед|политическ|сексуальн|судимост|кредит|долг|зарплат|доход/i.test(value);
}

function parseJsonObject(value) {
  const text = String(value || "").trim()
    .replace(/^\uFEFF/, "")
    .replace(/^\x60{3}(?:json)?\s*/i, "")
    .replace(/\s*\x60{3}$/i, "");
  try { return JSON.parse(text); } catch { /* try bounded object */ }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}

async function extractAndStoreMemories({
  token,
  userId,
  familyId,
  conversationId,
  messages
}) {
  const transcript = messages
    .slice(-10)
    .map(item => (item.role === "assistant" ? "Помощник: " : "Пользователь: ") + item.content)
    .join("\n");

  const extraction = await generateAssistantText({
    system: [
      "Ты аккуратно выделяешь полезные долговременные факты из семейного диалога.",
      "Верни только корректный JSON без Markdown и пояснений.",
      "Формат: { \"private_facts\": [{\"content\":\"...\",\"category\":\"...\",\"importance\":1,\"confidence\":0.0}], \"shared_facts\": [{\"content\":\"...\",\"category\":\"...\",\"importance\":1,\"confidence\":0.0}] }.",
      "Сохраняй только явно сказанные, устойчивые и действительно полезные факты. Не делай выводов по косвенным признакам.",
      "Личные факты о текущем собеседнике клади только в private_facts. Общие факты о семье клади в shared_facts только если пользователь явно говорит о семье как о целом.",
      "Не извлекай сведения о здоровье, диагнозах, лекарствах, религии, политике, этнической принадлежности, сексуальной жизни, криминальной истории, финансовом положении, точных адресах, контактах, паролях или секретах.",
      "Не сохраняй разовые планы, текущие эмоции, случайные темы разговора, предположения и сведения о третьих лицах, не относящиеся к семье.",
      "Если подходящих фактов нет, верни пустые массивы. Не более двух фактов в каждом массиве. Уверенность указывай от 0 до 1."
    ].join(" "),
    messages: [{ role: "user", content: transcript }],
    maxOutputTokens: 300
  });

  const parsed = parseJsonObject(extraction.answer);
  if (!parsed) return;

  const privateFacts = Array.isArray(parsed.private_facts)
    ? parsed.private_facts.slice(0, 2)
    : [];
  const sharedFacts = Array.isArray(parsed.shared_facts)
    ? parsed.shared_facts.slice(0, 2)
    : [];

  for (const fact of privateFacts) {
    const value = String(fact?.content || "").trim().slice(0, 240);
    const confidence = Number(fact?.confidence);
    if (!value || value.length < 8 || isSensitiveOrIdentifying(value) || confidence < 0.82) continue;

    const duplicateParams = new URLSearchParams({
      select: "id",
      family_id: "eq." + familyId,
      owner_user_id: "eq." + userId,
      visibility: "eq.private",
      content: "eq." + value,
      limit: "1"
    });
    const duplicates = await supabaseUserRequest(
      "family_memories?" + duplicateParams.toString(),
      token,
      { method: "GET" }
    );
    if (Array.isArray(duplicates) && duplicates.length) continue;

    await supabaseUserRequest(
      "family_memories",
      token,
      {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          family_id: familyId,
          owner_user_id: userId,
          visibility: "private",
          content: value,
          category: String(fact.category || "general").slice(0, 40),
          importance: Math.max(1, Math.min(5, Number(fact.importance) || 2)),
          source_conversation_id: conversationId
        })
      }
    );
  }

  for (const fact of sharedFacts) {
    const value = String(fact?.content || "").trim().slice(0, 240);
    const confidence = Number(fact?.confidence);
    if (!value || value.length < 8 || isSensitiveOrIdentifying(value) || confidence < 0.85) continue;

    const duplicateParams = new URLSearchParams({
      select: "id",
      family_id: "eq." + familyId,
      user_id: "eq." + userId,
      visibility: "eq.shared",
      content: "eq." + value,
      status: "eq.pending",
      limit: "1"
    });
    const duplicates = await supabaseUserRequest(
      "family_memory_candidates?" + duplicateParams.toString(),
      token,
      { method: "GET" }
    );
    if (Array.isArray(duplicates) && duplicates.length) continue;

    await supabaseUserRequest(
      "family_memory_candidates",
      token,
      {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          family_id: familyId,
          user_id: userId,
          visibility: "shared",
          content: value,
          category: String(fact.category || "family").slice(0, 40),
          confidence,
          status: "pending",
          source_conversation_id: conversationId
        })
      }
    );
  }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET" && req.method !== "POST" && req.method !== "DELETE") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const token = getBearerToken(req);
    const user = await verifyUser(token);
    const membership = await requireFamily(token, user.id);

    if (req.method === "DELETE") {
      const url = requestUrl(req);
      const conversationId = String(
        url.searchParams.get("conversationId") || url.searchParams.get("id") || ""
      ).trim();

      if (!conversationId) {
        return res.status(400).json({ error: "Не указан диалог для удаления." });
      }

      const conversation = await loadConversation(
        token, user.id, membership.family_id, conversationId
      );
      if (!conversation) {
        return res.status(404).json({ error: "Диалог не найден." });
      }

      await supabaseUserRequest(
        "family_conversations?id=eq." + encodeURIComponent(conversation.id) +
          "&user_id=eq." + encodeURIComponent(user.id) +
          "&family_id=eq." + encodeURIComponent(membership.family_id),
        token,
        {
          method: "DELETE",
          headers: { Prefer: "return=minimal" }
        }
      );

      return res.status(200).json({ deleted: true, conversationId: conversation.id });
    }

    if (req.method === "GET") {
      const url = requestUrl(req);
      const conversationId = url.searchParams.get("conversationId");

      if (conversationId) {
        const conversation = await loadConversation(
          token, user.id, membership.family_id, conversationId
        );
        if (!conversation) {
          return res.status(404).json({ error: "Диалог не найден." });
        }
        const messages = await loadMessages(token, conversation.id, 80);
        return res.status(200).json({ conversation, messages });
      }

      const params = new URLSearchParams({
        select: "id,title,mode,category,updated_at",
        family_id: "eq." + membership.family_id,
        user_id: "eq." + user.id,
        category: "eq." + (url.searchParams.get("category") === "work" ? "work" : "personal"),
        order: "updated_at.desc",
        limit: "30"
      });
      const conversations = await supabaseUserRequest(
        "family_conversations?" + params.toString(),
        token,
        { method: "GET" }
      );
      return res.status(200).json({
        conversations: Array.isArray(conversations) ? conversations : []
      });
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const message = String(body.message || "").trim();
    if (!message) return res.status(400).json({ error: "Напиши сообщение." });
    if (message.length > MAX_MESSAGE_LENGTH) {
      return res.status(413).json({ error: "Сообщение слишком длинное. Максимум 6000 символов." });
    }

    const requestedConversationId = String(body.conversationId || "");
    let conversation = requestedConversationId
      ? await loadConversation(token, user.id, membership.family_id, requestedConversationId)
      : null;

    if (requestedConversationId && !conversation) {
      return res.status(404).json({ error: "Диалог не найден или у тебя нет к нему доступа." });
    }
    if (conversation && body.category &&
        (body.category === "work" ? "work" : "personal") !== (conversation.category || "personal")) {
      return res.status(409).json({ error: "Этот диалог находится в другом разделе." });
    }

    if (!conversation) {
      const mode = ["general", "tutor", "planner"].includes(body.mode)
        ? body.mode
        : "auto";
      const title = message.replace(/\s+/g, " ").slice(0, 72);
      const created = await supabaseUserRequest(
        "family_conversations?select=id,family_id,user_id,title,mode,category,updated_at",
        token,
        {
          method: "POST",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({
            family_id: membership.family_id,
            user_id: user.id,
            title,
            mode,
            category: body.category === "work" ? "work" : "personal"
          })
        }
      );
      conversation = Array.isArray(created) ? created[0] : null;
      if (!conversation?.id) throw new Error("Could not create conversation");
    }

    const previousMessages = await loadMessages(token, conversation.id, 200);
    const contextMessages = previousMessages.slice(-12);
    const memories = await loadMemories(token, membership.family_id);
    const agent = resolveAgent(body.mode || conversation.mode, message);
    const system = buildSystemPrompt(membership, memories, agent);
    const modelMessages = [
      ...contextMessages.map(item => ({
        role: item.role,
        content: item.content
      })),
      { role: "user", content: message }
    ];

    const generated = await generateAssistantText({
      system,
      messages: modelMessages,
      maxOutputTokens: 900
    });
    const answer = String(generated.answer || "").trim();
    if (!answer) throw new Error("AI returned an empty answer");

    const turnTimestamp = Date.now();
    await supabaseUserRequest(
      "family_messages",
      token,
      {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify([
          {
            conversation_id: conversation.id,
            family_id: membership.family_id,
            user_id: user.id,
            role: "user",
            content: message,
            created_at: new Date(turnTimestamp).toISOString()
          },
          {
            conversation_id: conversation.id,
            family_id: membership.family_id,
            user_id: user.id,
            role: "assistant",
            content: answer,
            created_at: new Date(turnTimestamp + 1).toISOString()
          }
        ])
      }
    );

    await supabaseUserRequest(
      "family_conversations?id=eq." + conversation.id +
        "&user_id=eq." + user.id,
      token,
      {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          updated_at: new Date().toISOString(),
          mode: ["auto", "general", "tutor", "planner"].includes(body.mode)
            ? body.mode
            : conversation.mode
        })
      }
    );

    const turnCount = previousMessages.filter(item => item.role === "user").length + 1;
    if (turnCount % MEMORY_INTERVAL === 0) {
      const memoryWork = extractAndStoreMemories({
        token,
        userId: user.id,
        familyId: membership.family_id,
        conversationId: conversation.id,
        messages: [
          ...previousMessages,
          { role: "user", content: message },
          { role: "assistant", content: answer }
        ]
      }).catch(error => {
        console.warn("Automatic memory extraction skipped:", error?.name || "Error");
      });
      waitUntil(memoryWork);
    }

    return res.status(200).json({
      conversationId: conversation.id,
      answer,
      agent: { id: agent.id, label: agent.label },
      provider: generated.provider,
      memoryExtractionScheduled: turnCount % MEMORY_INTERVAL === 0
    });
  } catch (error) {
    return safeError(res, error);
  }
}
