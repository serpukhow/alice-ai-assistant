import { getSupabasePublicConfig } from "../../../lib/family/supabase.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { url, publishableKey } = getSupabasePublicConfig();
  const refreshToken = String(req.body?.refresh_token || "").trim();

  if (!url || !publishableKey) {
    return res.status(503).json({
      error: "Сервис авторизации временно недоступен. Попробуй позже."
    });
  }
  if (refreshToken.length < 20 || refreshToken.length > 4096) {
    return res.status(400).json({
      error: "Не удалось прочитать сохранённый вход.",
      sessionInvalid: true,
      code: "refresh_token_missing"
    });
  }

  try {
    const response = await fetch(url + "/auth/v1/token?grant_type=refresh_token", {
      method: "POST",
      headers: {
        apikey: publishableKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ refresh_token: refreshToken }),
      signal: AbortSignal.timeout(10000)
    });
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const code = String(data.error_code || data.code || data.error || "").slice(0, 80);
      const detail = String(
        data.msg || data.message || data.error_description || ""
      ).slice(0, 180);
      const invalid = [400, 401].includes(response.status) &&
        /(invalid_grant|refresh_token_not_found|invalid refresh token|refresh token.*(expired|invalid|used|not found)|token.*(expired|invalid))/i.test(
          code + " " + detail
        );

      console.warn("Family session refresh rejected:", {
        status: response.status,
        code,
        invalid
      });
      return res.status(invalid ? 401 : 503).json({
        error: invalid
          ? "Сохранённая сессия больше не действует. Войди по номеру и паролю."
          : "Не удалось обновить сохранённый вход. Проверь подключение и повтори попытку.",
        code: invalid ? "refresh_token_invalid" : "refresh_temporarily_unavailable",
        sessionInvalid: invalid
      });
    }

    if (!data?.access_token || !data?.refresh_token) {
      console.error("Family session refresh returned an incomplete session.");
      return res.status(502).json({
        error: "Сервис авторизации вернул неполные данные. Попробуй ещё раз."
      });
    }

    return res.status(200).json(data);
  } catch (error) {
    console.error("Family session refresh failed:", {
      name: String(error?.name || "Error").slice(0, 40)
    });
    return res.status(503).json({
      error: "Не удалось связаться с сервисом авторизации. Сохранённый вход не удалён."
    });
  }
}
