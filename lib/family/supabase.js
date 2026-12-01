const SUPABASE_URL = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_PUBLISHABLE_KEY =
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  "";

export function getSupabasePublicConfig() {
  return {
    url: SUPABASE_URL,
    publishableKey: SUPABASE_PUBLISHABLE_KEY
  };
}

export function getBearerToken(req) {
  const header = req?.headers?.authorization || req?.headers?.Authorization || "";
  const match = String(header).match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

export async function verifyUser(accessToken) {
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    const error = new Error("Supabase public key is not configured");
    error.statusCode = 503;
    throw error;
  }

  if (!accessToken) {
    const error = new Error("Authentication required");
    error.statusCode = 401;
    throw error;
  }

  const response = await fetch(SUPABASE_URL + "/auth/v1/user", {
    method: "GET",
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: "Bearer " + accessToken
    },
    signal: AbortSignal.timeout(6000)
  });

  const user = await response.json().catch(() => null);
  if (!response.ok || !user?.id) {
    const error = new Error("Invalid or expired session");
    error.statusCode = 401;
    throw error;
  }
  return user;
}

export async function supabaseUserRequest(path, accessToken, options = {}) {
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    const error = new Error("Supabase public key is not configured");
    error.statusCode = 503;
    throw error;
  }

  const { timeoutMs = 7000, headers = {}, ...fetchOptions } = options;
  const response = await fetch(SUPABASE_URL + "/rest/v1/" + path, {
    ...fetchOptions,
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: "Bearer " + accessToken,
      "Content-Type": "application/json",
      ...headers
    },
    signal: AbortSignal.timeout(timeoutMs)
  });

  const raw = await response.text();
  let data = null;
  if (raw) {
    try { data = JSON.parse(raw); } catch { data = raw; }
  }

  if (!response.ok) {
    const error = new Error(
      typeof data === "object" && data?.message
        ? data.message
        : "Supabase request failed: " + response.status
    );
    error.statusCode = response.status === 401
      ? 401
      : response.status >= 500
        ? 503
        : response.status;
    error.code = typeof data === "object" && data
      ? String(data.code || data.error || "").slice(0, 40)
      : "";
    throw error;
  }
  return data;
}

export async function requireFamily(accessToken, userId) {
  const params = new URLSearchParams({
    select: "id,family_id,user_id,display_name,role",
    user_id: "eq." + userId,
    limit: "1"
  });
  const rows = await supabaseUserRequest(
    "family_members?" + params.toString(),
    accessToken,
    { method: "GET" }
  );
  if (!Array.isArray(rows) || !rows[0]) {
    const error = new Error("Family membership is required");
    error.statusCode = 403;
    throw error;
  }
  return rows[0];
}

export function sendJson(res, status, payload) {
  res.status(status).json(payload);
}
