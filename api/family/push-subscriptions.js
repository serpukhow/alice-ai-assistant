import {
  getBearerToken,
  verifyUser,
  requireFamily,
  supabaseUserRequest
} from "../../lib/family/supabase.js";

function safeError(res, error) {
  const status = Number(error?.statusCode) || 500;
  console.error("Family push subscription error:", error?.name || "Error");
  return res.status(status).json({
    error: status === 401
      ? "Сессия истекла. Войди снова."
      : status === 403
        ? "У этого профиля нет доступа к уведомлениям семьи."
        : "Не удалось настроить уведомления. Попробуй ещё раз."
  });
}

function validEndpoint(value) {
  try {
    const url = new URL(String(value || ""));
    const host = url.hostname.toLowerCase();
    const browserPushHost =
      host === "fcm.googleapis.com" ||
      host.endsWith(".push.apple.com") ||
      host === "updates.push.services.mozilla.com" ||
      host.endsWith(".push.services.mozilla.com") ||
      host.endsWith(".notify.windows.com");
    return url.protocol === "https:" && !url.username && !url.password &&
      browserPushHost && url.href.length <= 2048
      ? url.href
      : "";
  } catch {
    return "";
  }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST" && req.method !== "DELETE") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const token = getBearerToken(req);
    const user = await verifyUser(token);
    const membership = await requireFamily(token, user.id);
    const body = req.body && typeof req.body === "object" ? req.body : {};

    if (req.method === "POST") {
      const subscription = body.subscription && typeof body.subscription === "object"
        ? body.subscription
        : {};
      const endpoint = validEndpoint(subscription.endpoint);
      const p256dh = String(subscription.keys?.p256dh || "");
      const auth = String(subscription.keys?.auth || "");

      if (!endpoint || p256dh.length < 20 || p256dh.length > 256 ||
          auth.length < 8 || auth.length > 128) {
        return res.status(400).json({ error: "Некорректная подписка браузера на уведомления." });
      }

      await supabaseUserRequest(
        "family_push_subscriptions?on_conflict=user_id,endpoint",
        token,
        {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify({
            family_id: membership.family_id,
            user_id: user.id,
            endpoint,
            p256dh,
            auth,
            user_agent: String(req.headers["user-agent"] || "").slice(0, 240)
          })
        }
      );
      return res.status(200).json({ saved: true });
    }

    const endpoint = validEndpoint(body.endpoint);
    if (!endpoint) return res.status(400).json({ error: "Не указан адрес подписки." });
    const params = new URLSearchParams({
      user_id: "eq." + user.id,
      endpoint: "eq." + endpoint
    });
    await supabaseUserRequest(
      "family_push_subscriptions?" + params.toString(),
      token,
      { method: "DELETE", headers: { Prefer: "return=minimal" } }
    );
    return res.status(200).json({ removed: true });
  } catch (error) {
    return safeError(res, error);
  }
}
