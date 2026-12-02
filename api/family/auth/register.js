import { createHash } from "node:crypto";

const ADMIN_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  "";

function normalizePhone(value) {
  let phone = String(value || "").trim();
  for (const separator of [" ", "\t", "(", ")", "-", "."]) {
    phone = phone.replaceAll(separator, "");
  }
  if (phone.startsWith("00")) phone = "+" + phone.slice(2);
  if (!phone.startsWith("+")) {
    if (phone.length === 11 && phone[0] === "8" && /^[0-9]+$/.test(phone)) {
      phone = "+7" + phone.slice(1);
    } else if (phone.length === 11 && phone[0] === "7" && /^[0-9]+$/.test(phone)) {
      phone = "+" + phone;
    } else if (phone.length === 10 && /^[0-9]+$/.test(phone)) {
      phone = "+7" + phone;
    }
  }
  const digits = phone.startsWith("+") ? phone.slice(1) : "";
  if (!phone.startsWith("+") || digits.length < 8 || digits.length > 15 ||
      digits[0] === "0" || !/^[0-9]+$/.test(digits)) {
    const error = new Error("Укажи номер в международном формате, например +7 900 000-00-00.");
    error.statusCode = 400;
    throw error;
  }
  return "+" + digits;
}

function authEmailForPhone(phone) {
  return "member-" + phone.slice(1) + "@family-assistant.example.com";
}

async function parseResponse(response) {
  return response.json().catch(() => ({}));
}

async function adminListUserByPhone(url, phone) {
  const pageSize = 100;
  for (let page = 1; page <= 10; page += 1) {
    const listUrl = new URL(url + "/auth/v1/admin/users");
    listUrl.searchParams.set("page", String(page));
    listUrl.searchParams.set("per_page", String(pageSize));
    const response = await fetch(listUrl, {
      headers: {
        apikey: ADMIN_KEY,
        Authorization: "Bearer " + ADMIN_KEY
      },
      signal: AbortSignal.timeout(8000)
    });
    const payload = await parseResponse(response);
    if (!response.ok) {
      throw new Error("Supabase не смог проверить существующие аккаунты.");
    }
    const users = Array.isArray(payload.users) ? payload.users : [];
    if (users.some(user => {
      try { return user.phone && normalizePhone(user.phone) === phone; }
      catch { return false; }
    })) return true;
    if (users.length < pageSize) return false;
  }
  throw new Error("Не удалось проверить все аккаунты. Попробуй позже.");
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  let createdUserId = "";
  try {
    const url = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
    const publishableKey =
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_ANON_KEY ||
      "";
    if (!url || !publishableKey || !ADMIN_KEY) {
      return res.status(503).json({ error: "Регистрация временно недоступна." });
    }

    const phone = normalizePhone(req.body?.phone);
    const password = String(req.body?.password || "");
    const code = String(req.body?.code || "").trim().toUpperCase();
    const displayName = String(req.body?.displayName || "").trim().slice(0, 60);
    if (password.length < 9 || password.length > 128) {
      return res.status(400).json({ error: "Пароль должен содержать от 9 до 128 символов." });
    }
    if (!/^[A-Z0-9]{8,20}$/.test(code) || !displayName) {
      return res.status(400).json({ error: "Укажи действующий код приглашения и своё имя." });
    }

    const codeHash = createHash("sha256").update(code, "utf8").digest("hex");
    const inviteUrl = new URL(url + "/rest/v1/family_invites");
    inviteUrl.searchParams.set("select", "id,expires_at,used_count,max_uses");
    inviteUrl.searchParams.set("code_hash", "eq." + codeHash);
    inviteUrl.searchParams.set("expires_at", "gt." + new Date().toISOString());
    inviteUrl.searchParams.set("limit", "1");
    const inviteResponse = await fetch(inviteUrl, {
      headers: {
        apikey: ADMIN_KEY,
        Authorization: "Bearer " + ADMIN_KEY
      },
      signal: AbortSignal.timeout(6000)
    });
    const inviteRows = await parseResponse(inviteResponse);
    if (!inviteResponse.ok) {
      return res.status(503).json({ error: "Не удалось проверить приглашение. Попробуй позже." });
    }
    const invite = Array.isArray(inviteRows) ? inviteRows[0] : null;
    if (!invite || Number(invite.used_count) >= Number(invite.max_uses)) {
      return res.status(400).json({ error: "Код приглашения недействителен, уже использован или истёк." });
    }

    if (await adminListUserByPhone(url, phone)) {
      return res.status(409).json({
        error: "Аккаунт с этим номером уже существует. Войди с номером и своим паролем."
      });
    }

    const createResponse = await fetch(url + "/auth/v1/admin/users", {
      method: "POST",
      headers: {
        apikey: ADMIN_KEY,
        Authorization: "Bearer " + ADMIN_KEY,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        email: authEmailForPhone(phone),
        email_confirm: true,
        phone,
        phone_confirm: true,
        password
      }),
      signal: AbortSignal.timeout(10000)
    });
    const created = await parseResponse(createResponse);
    const user = created.user || created;
    if (!createResponse.ok || !user?.id) {
      return res.status(409).json({
        error: "Не удалось создать аккаунт с этим номером. Возможно, он уже зарегистрирован."
      });
    }
    createdUserId = user.id;

    const signInResponse = await fetch(url + "/auth/v1/token?grant_type=password", {
      method: "POST",
      headers: {
        apikey: publishableKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ email: authEmailForPhone(phone), password }),
      signal: AbortSignal.timeout(10000)
    });
    const session = await parseResponse(signInResponse);
    if (!signInResponse.ok || !session.access_token) {
      console.error("Family invite registration sign-in failed:", signInResponse.status);
      return res.status(503).json({
        error: "Аккаунт создан, но вход не завершён. Попробуй войти по номеру и паролю."
      });
    }

    const joinResponse = await fetch(url + "/rest/v1/rpc/join_family", {
      method: "POST",
      headers: {
        apikey: publishableKey,
        Authorization: "Bearer " + session.access_token,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        p_code: code,
        p_display_name: displayName
      }),
      signal: AbortSignal.timeout(10000)
    });
    const joinPayload = await parseResponse(joinResponse);
    if (!joinResponse.ok) {
      console.warn("Family invite registration created account but join did not complete:", joinResponse.status);
      return res.status(200).json({
        ...session,
        familyJoined: false,
        registrationNotice:
          "Аккаунт создан, но приглашение не применилось. Введи код ещё раз в разделе «Подключим семью» или попроси владельца создать новый."
      });
    }

    return res.status(200).json({ ...session, familyJoined: true });
  } catch (error) {
    console.error("Family invite registration failed:", {
      name: String(error?.name || "Error").slice(0, 40),
      status: Number(error?.statusCode) || 500,
      message: String(error?.message || "Unknown error").slice(0, 160)
    });
    return res.status(error.statusCode || 500).json({
      error: error.message || "Не удалось создать аккаунт по приглашению."
    });
  }
}
