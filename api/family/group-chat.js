import { waitUntil } from "@vercel/functions";
import {
  getBearerToken,
  verifyUser,
  requireFamily,
  supabaseUserRequest
} from "../../lib/family/supabase.js";

const MAX_MESSAGE_LENGTH = 6000;
const SUPABASE_URL = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const ADMIN_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  "";
const VAPID_PUBLIC_KEY = String(process.env.VAPID_PUBLIC_KEY || "");
const VAPID_PRIVATE_KEY = String(process.env.VAPID_PRIVATE_KEY || "");

function allowedPushEndpoint(value) {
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

async function sendFamilyPush({ familyId, senderId, message }) {
  if (!SUPABASE_URL || !ADMIN_KEY || !VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) return;

  try {
    const url = new URL(SUPABASE_URL + "/rest/v1/family_push_subscriptions");
    url.searchParams.set("select", "id,user_id,endpoint,p256dh,auth");
    url.searchParams.set("family_id", "eq." + familyId);
    url.searchParams.set("user_id", "neq." + senderId);
    url.searchParams.set("limit", "100");

    const response = await fetch(url, {
      headers: {
        apikey: ADMIN_KEY,
        Authorization: "Bearer " + ADMIN_KEY
      },
      signal: AbortSignal.timeout(7000)
    });
    if (!response.ok) {
      console.error("Family push subscription lookup failed:", response.status);
      return;
    }

    const subscriptions = await response.json().catch(() => []);
    if (!Array.isArray(subscriptions) || !subscriptions.length) return;

    const trustedSubscriptions = subscriptions.filter(item =>
      allowedPushEndpoint(item.endpoint) &&
      item.p256dh && item.auth
    );
    if (!trustedSubscriptions.length) return;

    const webPushModule = await import("web-push");
    const webPush = webPushModule.default || webPushModule;
    webPush.setVapidDetails(
      "https://alice-ai-assistant-1c7l.vercel.app",
      VAPID_PUBLIC_KEY,
      VAPID_PRIVATE_KEY
    );

    const payload = JSON.stringify({
      title: "Семейный чат",
      body: (String(message.sender_name || "Участник семьи") + ": " +
        String(message.content || "")).slice(0, 150),
      icon: "/family/icon-192.png",
      badge: "/family/icon-192.png",
      tag: "family-message-" + String(message.id || Date.now()),
      url: "/family/?view=group-chat"
    });

    await Promise.allSettled(trustedSubscriptions.map(async item => {
      try {
        await webPush.sendNotification(
          {
            endpoint: item.endpoint,
            keys: { p256dh: item.p256dh, auth: item.auth }
          },
          payload,
          { TTL: 120, urgency: "high", timeout: 7000 }
        );
      } catch (error) {
        const status = Number(error?.statusCode || error?.status);
        if (status === 404 || status === 410) {
          const removeUrl = new URL(SUPABASE_URL + "/rest/v1/family_push_subscriptions");
          removeUrl.searchParams.set("id", "eq." + item.id);
          await fetch(removeUrl, {
            method: "DELETE",
            headers: {
              apikey: ADMIN_KEY,
              Authorization: "Bearer " + ADMIN_KEY,
              Prefer: "return=minimal"
            },
            signal: AbortSignal.timeout(5000)
          }).catch(() => {});
        } else {
          console.error("Family push delivery failed:", status || "unknown");
        }
      }
    }));
  } catch (error) {
    console.error("Family push delivery error:", error?.name || "Error");
  }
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

    const message = Array.isArray(rows) ? rows[0] || null : null;
    if (message) {
      waitUntil(sendFamilyPush({
        familyId: membership.family_id,
        senderId: user.id,
        message
      }));
    }

    return res.status(201).json({ message });
  } catch (error) {
    return safeError(res, error);
  }
}
