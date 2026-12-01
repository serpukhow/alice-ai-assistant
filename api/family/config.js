import { getSupabasePublicConfig } from "../../lib/family/supabase.js";
import { getProviderStatus } from "../../lib/family/providers.js";
import { listAgents } from "../../lib/family/agents.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const supabase = getSupabasePublicConfig();
  const provider = getProviderStatus();

  return res.status(200).json({
    app: "family-assistant",
    version: "1.0.0",
    authReady: Boolean(supabase.url && supabase.publishableKey),
    passwordLoginReady: Boolean(
      (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY) &&
      String(process.env.FAMILY_SHARED_PASSWORD || "").length >= 9
    ),
    supabaseUrl: supabase.url,
    supabasePublishableKey: supabase.publishableKey,
    pushReady: Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY),
    liveVoiceReady: process.env.FAMILY_GEMINI_LIVE_ENABLED === "true" && Boolean(process.env.GEMINI_API_KEY),
    liveVoiceModel: "gemini-3.8-live",
    webPushPublicKey: process.env.VAPID_PUBLIC_KEY || "",
    provider: {
      primary: provider.primary,
      fallback: provider.fallback,
      openaiReady: provider.openaiReady,
      openaiModel: provider.openaiModel
    },
    agents: listAgents()
  });
}
