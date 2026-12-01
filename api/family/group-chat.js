import {
  getBearerToken,
  verifyUser,
  requireFamily,
  supabaseUserRequest
} from "../../lib/family/supabase.js";

const MAX_MESSAGE_LENGTH = 6000;

function safeError(res, error) {
  const status = Number(error?.statusCode) || 500;
  console.error("Family group chat error:", error?.name || "Error");
  return res.status(status).json({
    error: status === 401
      ? "Сессия истекла. Войди снова."
      : status === 403
        ? "У этого профиля нет доступа к семейному чату."
        : "Не удалось выполнить запрос. Попробуй ещё раз."
  });
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const token = getBearerToken(req);
    const user = await verifyUser(token);
    const membership = await requireFamily(token, user.id);

    if (req.method === "GET") {
      const params = new URLSearchParams({
        select: "id,user_id,sender_name,content,created_at",
        family_id: "eq." + membership.family_id,
        order: "created_at.desc",
        limit: "100"
      });
      const rows = await supabaseUserRequest(
        "family_group_messages?" + params.toString(),
        token,
        { method: "GET" }
      );
      return res.status(200).json({
        messages: Array.isArray(rows) ? rows.reverse() : []
      });
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const content = String(body.message || "").trim();
    if (!content) return res.status(400).json({ error: "Напиши сообщение." });
    if (content.length > MAX_MESSAGE_LENGTH) {
      return res.status(413).json({ error: "Сообщение слишком длинное. Максимум 6000 символов." });
    }

    const rows = await supabaseUserRequest(
      "family_group_messages?select=id,user_id,sender_name,content,created_at",
      token,
      {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          family_id: membership.family_id,
          user_id: user.id,
          sender_name: membership.display_name || "Участник семьи",
          content
        })
      }
    );

    return res.status(201).json({
      message: Array.isArray(rows) ? rows[0] || null : null
    });
  } catch (error) {
    return safeError(res, error);
  }
}
