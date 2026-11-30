import {
  getBearerToken,
  verifyUser,
  requireFamily,
  supabaseUserRequest
} from "../../lib/family/supabase.js";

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
      const memories = await supabaseUserRequest(
        "family_memories?select=id,content,category,visibility,importance,created_at&family_id=eq." +
          encodeURIComponent(membership.family_id) +
          "&order=importance.desc,updated_at.desc&limit=100",
        token,
        { method: "GET" }
      );
      const candidates = await supabaseUserRequest(
        "family_memory_candidates?select=id,content,category,visibility,confidence,created_at&family_id=eq." +
          encodeURIComponent(membership.family_id) +
          "&user_id=eq." + encodeURIComponent(user.id) +
          "&status=eq.pending&order=created_at.desc&limit=50",
        token,
        { method: "GET" }
      );
      return res.status(200).json({
        memories: Array.isArray(memories) ? memories : [],
        candidates: Array.isArray(candidates) ? candidates : []
      });
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};
    if (body.action === "delete") {
      const id = String(body.id || "");
      if (!/^[0-9a-f-]{36}$/i.test(id)) {
        return res.status(400).json({ error: "Некорректный идентификатор записи." });
      }
      await supabaseUserRequest(
        "family_memories?id=eq." + encodeURIComponent(id) +
          "&family_id=eq." + encodeURIComponent(membership.family_id),
        token,
        { method: "DELETE", headers: { Prefer: "return=minimal" } }
      );
      return res.status(200).json({ ok: true });
    }

    if (body.action === "approve-shared") {
      const id = String(body.id || "");
      if (!/^[0-9a-f-]{36}$/i.test(id)) {
        return res.status(400).json({ error: "Некорректный идентификатор записи." });
      }
      await supabaseUserRequest(
        "rpc/approve_family_memory_candidate",
        token,
        {
          method: "POST",
          body: JSON.stringify({ p_candidate_id: id })
        }
      );
      return res.status(200).json({ ok: true });
    }

    if (body.action === "reject-candidate") {
      const id = String(body.id || "");
      if (!/^[0-9a-f-]{36}$/i.test(id)) {
        return res.status(400).json({ error: "Некорректный идентификатор записи." });
      }
      await supabaseUserRequest(
        "family_memory_candidates?id=eq." + encodeURIComponent(id) +
          "&user_id=eq." + encodeURIComponent(user.id),
        token,
        {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ status: "rejected" })
        }
      );
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: "Неизвестное действие." });
  } catch (error) {
    console.error("Family memory error:", error?.name || "Error");
    return res.status(error.statusCode || 500).json({
      error: String(error.message || "Не удалось обработать память.")
    });
  }
}
