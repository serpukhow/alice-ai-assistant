import { getSupabasePublicConfig } from "../../../lib/family/supabase.js";

const ADMIN_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  "";

function isDigits(value) {
  return value.length > 0 && [...value].every(char => char >= "0" && char <= "9");
}

function normalizePhone(value) {
  let phone = String(value || "").trim();
  for (const separator of [" ", "\t", "(", ")", "-", "."]) {
    phone = phone.replaceAll(separator, "");
  }

  if (phone.startsWith("00")) phone = "+" + phone.slice(2);
  if (!phone.startsWith("+")) {
    if (phone.length === 11 && phone[0] === "8" && isDigits(phone)) {
      phone = "+7" + phone.slice(1);
    } else if (phone.length === 11 && phone[0] === "7" && isDigits(phone)) {
      phone = "+" + phone;
    } else if (phone.length === 10 && isDigits(phone)) {
      phone = "+7" + phone;
    }
  }

  const digits = phone.startsWith("+") ? phone.slice(1) : "";
  if (!phone.startsWith("+") || digits.length < 8 || digits.length > 15 ||
      digits[0] === "0" || !isDigits(digits)) {
    const error = new Error("Укажи номер в международном формате, например +7 900 000-00-00.");
    error.statusCode = 400;
    throw error;
  }
  return "+" + digits;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const { url, publishableKey } = getSupabasePublicConfig();
    if (!url || !publishableKey || !ADMIN_KEY) {
      return res.status(503).json({
        error: "Телефонная авторизация ещё не настроена в Preview."
      });
    }

    const phone = normalizePhone(req.body?.phone);

    const allowlistUrl = new URL(url + "/rest/v1/family_phone_allowlist");
    allowlistUrl.searchParams.set("select", "slot");
    allowlistUrl.searchParams.set("phone_e164", "eq." + phone);
    allowlistUrl.searchParams.set("limit", "1");

    const allowlistResponse = await fetch(allowlistUrl, {
      headers: {
        apikey: ADMIN_KEY,
        Authorization: "Bearer " + ADMIN_KEY
      },
      signal: AbortSignal.timeout(6000)
    });

    if (!allowlistResponse.ok) {
      console.error("Family phone allowlist lookup failed:", allowlistResponse.status);
      return res.status(503).json({
        error: "Не удалось проверить семейный список номеров. Попробуй позже."
      });
    }

    const allowedRows = await allowlistResponse.json();
    if (!Array.isArray(allowedRows) || allowedRows.length !== 1) {
      return res.status(403).json({
        error: "Этот номер не включён в список четырёх разрешённых номеров семьи."
      });
    }

    const otpResponse = await fetch(url + "/auth/v1/otp", {
      method: "POST",
      headers: {
        apikey: publishableKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ phone, create_user: true }),
      signal: AbortSignal.timeout(10000)
    });

    const payload = await otpResponse.json().catch(() => ({}));
    if (!otpResponse.ok) {
      return res.status(otpResponse.status).json({
        error: payload.msg || payload.message || payload.error_description ||
          "Не удалось отправить код. Проверь настройки Phone Auth в Supabase."
      });
    }

    return res.status(200).json({ ok: true, phone });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      error: error.message || "Не удалось запросить код подтверждения."
    });
  }
}
