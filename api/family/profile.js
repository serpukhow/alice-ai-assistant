import {
  getBearerToken,
  verifyUser,
  supabaseUserRequest
} from "../../lib/family/supabase.js";

function fail(res, error) {
  return res.status(error.statusCode || 500).json({
    error: error.statusCode === 401
      ? "Сессия истекла. Войди снова."
      : String(error.message || "Не удалось выполнить запрос.")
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

    if (req.method === "GET") {
      const membershipRows = await supabaseUserRequest(
        "family_members?select=id,family_id,user_id,display_name,role&user_id=eq." +
          encodeURIComponent(user.id) +
          "&limit=1",
        token,
        { method: "GET" }
      );

      if (!Array.isArray(membershipRows) || !membershipRows[0]) {
        return res.status(200).json({
          user: { id: user.id, email: user.email || "" },
          family: null,
          members: []
        });
      }

      const membership = membershipRows[0];
      const familyRows = await supabaseUserRequest(
        "family_groups?select=id,name,created_at&id=eq." +
          encodeURIComponent(membership.family_id) +
          "&limit=1",
        token,
        { method: "GET" }
      );
      const members = await supabaseUserRequest(
        "family_members?select=id,user_id,display_name,role,created_at&family_id=eq." +
          encodeURIComponent(membership.family_id) +
          "&order=created_at.asc",
        token,
        { method: "GET" }
      );

      return res.status(200).json({
        user: { id: user.id, email: user.email || "" },
        membership,
        family: Array.isArray(familyRows) ? familyRows[0] || null : null,
        members: Array.isArray(members) ? members : []
      });
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const action = String(body.action || "");

    if (action === "create-family") {
      const name = String(body.name || "").trim().slice(0, 80);
      const displayName = String(body.displayName || "").trim().slice(0, 60);
      if (!name || !displayName) {
        return res.status(400).json({ error: "Укажи название семьи и своё имя." });
      }
      const result = await supabaseUserRequest(
        "rpc/create_family",
        token,
        {
          method: "POST",
          body: JSON.stringify({
            p_name: name,
            p_display_name: displayName
          })
        }
      );
      return res.status(200).json({ ok: true, familyId: result });
    }

    if (action === "join-family") {
      const code = String(body.code || "").trim().toUpperCase();
      const displayName = String(body.displayName || "").trim().slice(0, 60);
      if (!code || !displayName) {
        return res.status(400).json({ error: "Укажи код приглашения и своё имя." });
      }
      const result = await supabaseUserRequest(
        "rpc/join_family",
        token,
        {
          method: "POST",
          body: JSON.stringify({
            p_code: code,
            p_display_name: displayName
          })
        }
      );
      return res.status(200).json({ ok: true, familyId: result });
    }

    if (action === "create-invite") {
      const rows = await supabaseUserRequest(
        "rpc/create_family_invite",
        token,
        {
          method: "POST",
          body: JSON.stringify({ p_expires_hours: 168 })
        }
      );
      return res.status(200).json({ ok: true, code: rows });
    }

    if (action === "update-name") {
      const displayName = String(body.displayName || "").trim().slice(0, 60);
      if (!displayName) {
        return res.status(400).json({ error: "Имя не может быть пустым." });
      }
      await supabaseUserRequest(
        "family_members?user_id=eq." + encodeURIComponent(user.id),
        token,
        {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ display_name: displayName })
        }
      );
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: "Неизвестное действие." });
  } catch (error) {
    console.error("Family profile error:", error?.name || "Error");
    return fail(res, error);
  }
}
