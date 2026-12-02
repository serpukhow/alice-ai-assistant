import { createHash, timingSafeEqual } from "node:crypto";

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
      const detail = String(payload.msg || payload.message || payload.error_description || payload.error || "unknown");
      console.error("Supabase admin list users failed:", response.status, payload.code || "", detail);
      throw new Error("Supabase не смог проверить аккаунты (HTTP " + response.status + "). " + detail);
    }

    const users = Array.isArray(payload.users) ? payload.users : [];
    const match = users.find(user => {
      try { return user.phone && normalizePhone(user.phone) === phone; }
      catch { return false; }
    });
    if (match) return match;
    if (users.length < pageSize) return null;
  }
  return null;
}

function authEmailForPhone(phone) {
  // Supabase's Email provider is used internally; the family UI still asks for a phone.
  // example.com is reserved for examples, and no mail is sent to this address.
  return "member-" + phone.slice(1) + "@family-assistant.example.com";
}

async function updatePhoneUser(url, user, phone, sharedPassword) {
  const response = await fetch(
    url + "/auth/v1/admin/users/" + encodeURIComponent(user.id),
    {
      method: "PUT",
      headers: {
        apikey: ADMIN_KEY,
        Authorization: "Bearer " + ADMIN_KEY,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        email: authEmailForPhone(phone),
        email_confirm: true,
        password: sharedPassword,
        phone,
        phone_confirm: true
      }),
      signal: AbortSignal.timeout(8000)
    }
  );

  const payload = await parseResponse(response);
  if (!response.ok) {
    const detail = String(payload.msg || payload.message || payload.error_description || payload.error || "unknown");
    console.error("Supabase admin update user failed:", response.status, payload.code || "", detail);
    throw new Error("Supabase не смог обновить аккаунт (HTTP " + response.status + "). " + detail);
  }
  return payload.user || payload;
}

function isProvisionedPhoneUser(user, phone) {
  if (!user?.id) return false;
  try {
    return String(user.email || "").toLowerCase() === authEmailForPhone(phone).toLowerCase() &&
      normalizePhone(user.phone) === phone;
  } catch {
    return false;
  }
}

function assertExpectedAuthUser(user, expectedAuthUserId) {
  if (expectedAuthUserId && user?.id !== expectedAuthUserId) {
    const error = new Error(
      "Этот номер уже привязан к другому семейному аккаунту. Обратись к владельцу приложения."
    );
    error.statusCode = 403;
    throw error;
  }
}

async function createOrReusePhoneUser(url, phone, sharedPassword, expectedAuthUserId) {
  const existing = await adminListUserByPhone(url, phone);
  if (existing?.id) {
    assertExpectedAuthUser(existing, expectedAuthUserId);
    if (isProvisionedPhoneUser(existing, phone)) return existing;
    // One-time migration of a legacy Auth user to the app's internal email alias.
    return updatePhoneUser(url, existing, phone, sharedPassword);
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
      password: sharedPassword
    }),
    signal: AbortSignal.timeout(10000)
  });

  const created = await parseResponse(createResponse);
  const user = created.user || created;
  if (!createResponse.ok || !user?.id) {
    // A concurrent first login may have created the same Auth user.
    const racedUser = await adminListUserByPhone(url, phone);
    if (racedUser?.id) {
      assertExpectedAuthUser(racedUser, expectedAuthUserId);
      if (isProvisionedPhoneUser(racedUser, phone)) return racedUser;
      return updatePhoneUser(url, racedUser, phone, sharedPassword);
    }
    const detail = String(created.msg || created.message || created.error_description || created.error || "unknown");
    console.error("Supabase admin create user failed:", createResponse.status, created.code || "", detail);
    throw new Error("Supabase не создал аккаунт (HTTP " + createResponse.status + "). " + detail);
  }

  return user;
}

async function registerInviteAccount(req, res, url, publishableKey) {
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
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const url = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
    const publishableKey =
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_ANON_KEY ||
      "";
    if (req.body?.action === "register") {
      return await registerInviteAccount(req, res, url, publishableKey);
    }
    const sharedPassword = String(process.env.FAMILY_SHARED_PASSWORD || "");

    if (!url || !publishableKey || !ADMIN_KEY) {
      return res.status(503).json({
        error: "Вход временно недоступен. Обратись к владельцу приложения."
      });
    }

    if (!password || password.length > 128) {
      return res.status(400).json({ error: "Введи пароль аккаунта." });
    }

    const allowlistUrl = new URL(url + "/rest/v1/family_phone_allowlist");
    allowlistUrl.searchParams.set("select", "slot,auth_user_id");
    allowlistUrl.searchParams.set("phone_e164", "eq." + phone);
    allowlistUrl.searchParams.set("limit", "1");

    const allowlistResponse = await fetch(allowlistUrl, {
      headers: {
        apikey: ADMIN_KEY,
        Authorization: "Bearer " + ADMIN_KEY
      },
      signal: AbortSignal.timeout(6000)
    });

    const allowlistRows = await parseResponse(allowlistResponse);
    if (!allowlistResponse.ok) {
      return res.status(503).json({
        error: "Не удалось проверить семейный список доступа. Попробуй позже."
      });
    }

    const allowlist = Array.isArray(allowlistRows) ? allowlistRows[0] || null : null;
    let user;

    if (allowlist) {
      // Existing family accounts retain their phone-to-Auth binding and shared password.
      if (sharedPassword.length < 9) {
        return res.status(503).json({
          error: "Вход владельца временно недоступен. Обратись к владельцу приложения."
        });
      }
      const suppliedPassword = Buffer.from(password, "utf8");
      const configuredPassword = Buffer.from(sharedPassword, "utf8");
      const passwordMatches =
        suppliedPassword.length === configuredPassword.length &&
        timingSafeEqual(suppliedPassword, configuredPassword);
      if (!passwordMatches) {
        return res.status(401).json({ error: "Неверный номер или пароль." });
      }

      user = await createOrReusePhoneUser(url, phone, sharedPassword, allowlist.auth_user_id);
      if (allowlist.auth_user_id && allowlist.auth_user_id !== user.id) {
        return res.status(403).json({
          error: "Этот номер уже привязан к другому семейному аккаунту. Обратись к владельцу приложения."
        });
      }

      if (!allowlist.auth_user_id) {
        const bindUrl = new URL(url + "/rest/v1/family_phone_allowlist");
        bindUrl.searchParams.set("slot", "eq." + allowlist.slot);
        const bindResponse = await fetch(bindUrl, {
          method: "PATCH",
          headers: {
            apikey: ADMIN_KEY,
            Authorization: "Bearer " + ADMIN_KEY,
            "Content-Type": "application/json",
            Prefer: "return=representation"
          },
          body: JSON.stringify({ auth_user_id: user.id }),
          signal: AbortSignal.timeout(6000)
        });
        const boundRows = await parseResponse(bindResponse);
        if (!bindResponse.ok || !Array.isArray(boundRows) || boundRows.length !== 1) {
          console.error("Family account binding failed:", bindResponse.status);
          return res.status(503).json({
            error: "Не удалось привязать семейный аккаунт к номеру. Попробуй ещё раз."
          });
        }
      }
    } else {
      // Invite-created members have their own password. Never provision or reset an
      // account during ordinary login: registration requires a valid family invite.
      user = await adminListUserByPhone(url, phone);
      if (!user?.id) {
        return res.status(401).json({
          error: "Аккаунт не найден. Если тебя пригласили в семью, создай аккаунт по коду приглашения."
        });
      }
      if (!isProvisionedPhoneUser(user, phone)) {
        return res.status(403).json({
          error: "Этот номер уже занят другим аккаунтом. Обратись к владельцу приложения."
        });
      }
    }

    // Authenticate through Supabase Email/password to avoid requiring an SMS provider.
    // The address is an internal alias; users continue entering their phone in the app.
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
    if (!signInResponse.ok) {
      return res.status(signInResponse.status).json({
        error: session.msg || session.message || session.error_description ||
          "Неверный номер или пароль."
      });
    }

    return res.status(200).json(session);
  } catch (error) {
    console.error("Family password login failed:", error.message);
    return res.status(error.statusCode || 500).json({
      error: error.message || "Не удалось войти в семейный помощник."
    });
  }
}
