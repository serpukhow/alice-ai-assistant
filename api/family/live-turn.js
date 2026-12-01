import {
  getBearerToken,
  verifyUser,
  requireFamily,
  supabaseUserRequest
} from "../../lib/family/supabase.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const token = getBearerToken(req);
    const user = await verifyUser(token);
    const member = await requireFamily(token, user.id);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const conversationId = String(body.conversationId || "").trim();
    const userText = String(body.userText || "").trim();
    const assistantText = String(body.assistantText || "").trim();

    if (!conversationId || !userText || !assistantText) {
      return res.status(400).json({ error: "Не удалось сохранить завершённую реплику." });
    }
    if (userText.length > 6000 || assistantText.length > 10000) {
      return res.status(413).json({ error: "Голосовая реплика слишком длинная для сохранения." });
    }

    const params = new URLSearchParams({
      select: "id",
      id: "eq." + conversationId,
      user_id: "eq." + user.id,
      family_id: "eq." + member.family_id,
      limit: "1"
    });
    const conversations = await supabaseUserRequest(
      "family_conversations?" + params.toString(),
      token,
      { method: "GET" }
    );
    if (!Array.isArray(conversations) || !conversations[0]) {
      return res.status(404).json({ error: "Диалог не найден или у тебя нет к нему доступа." });
    }

    const timestamp = Date.now();
    await supabaseUserRequest(
      "family_messages",
      token,
      {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify([
          {
            conversation_id: conversationId,
            family_id: member.family_id,
            user_id: user.id,
            role: "user",
            content: userText,
            created_at: new Date(timestamp).toISOString()
          },
          {
            conversation_id: conversationId,
            family_id: member.family_id,
            user_id: user.id,
            role: "assistant",
            content: assistantText,
            created_at: new Date(timestamp + 1).toISOString()
          }
        ])
      }
    );

    await supabaseUserRequest(
      "family_conversations?id=eq." + encodeURIComponent(conversationId) +
        "&user_id=eq." + encodeURIComponent(user.id) +
        "&family_id=eq." + encodeURIComponent(member.family_id),
      token,
      {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ updated_at: new Date().toISOString() })
      }
    );

    return res.status(200).json({ saved: true, conversationId });
  } catch (error) {
    const status = Number(error?.statusCode) === 401 ? 401
      : Number(error?.statusCode) === 403 ? 403 : 500;
    console.error("Family Live transcript save failed:", error?.name || "Error");
    return res.status(status).json({
      error: status === 401
        ? "Сессия истекла. Войди снова."
        : status === 403
          ? "У этого профиля нет доступа к семье."
          : "Не удалось сохранить голосовой диалог."
    });
  }
}
