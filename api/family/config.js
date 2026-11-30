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
    version: "0.1.0-preview",
    authReady: Boolean(supabase.url && supabase.publishableKey),
    passwordLoginReady: Boolean(
      (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY) &&
      String(process.env.FAMILY_SHARED_PASSWORD || "").length >= 12
    ),
    supabaseUrl: supabase.url,
    supabasePublishableKey: supabase.publishableKey,
    provider: {
      primary: provider.primary,
      fallback: provider.fallback,
      openaiReady: provider.openaiReady,
      openaiModel: provider.openaiModel
    },
    agents: listAgents()
  });
}
