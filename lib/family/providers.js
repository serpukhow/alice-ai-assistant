function getProviderOrder() {
  const primary = String(process.env.FAMILY_AI_PRIMARY || "gemini").toLowerCase();
  const fallback = String(
    process.env.FAMILY_AI_FALLBACK ||
    (primary === "openai" ? "gemini" : "cloudflare")
  ).toLowerCase();

  return [...new Set([primary, fallback])].filter(name =>
    ["gemini", "cloudflare", "openai"].includes(name)
  );
}

function toGeminiContents(messages) {
  return messages.map(message => ({
    role: message.role === "assistant" ? "model" : "user",
    parts: [{ text: String(message.content || "") }]
  }));
}

async function requestGemini(system, messages, maxOutputTokens) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("Gemini is not configured");
  }

  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": process.env.GEMINI_API_KEY
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: toGeminiContents(messages),
        generationConfig: {
          maxOutputTokens,
          thinkingConfig: { thinkingLevel: "MINIMAL" }
        }
      }),
      signal: AbortSignal.timeout(20000)
    }
  );

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error("Gemini API error: " + response.status);
  }

  const text = data?.candidates?.[0]?.content?.parts
    ?.map(part => part.text || "")
    .join("")
    .trim();

  if (!text) throw new Error("Gemini returned an empty response");
  return text;
}

async function requestCloudflare(system, messages, maxOutputTokens) {
  if (!process.env.CLOUDFLARE_ACCOUNT_ID || !process.env.CLOUDFLARE_AI_TOKEN) {
    throw new Error("Cloudflare is not configured");
  }

  const response = await fetch(
    "https://api.cloudflare.com/client/v4/accounts/" +
      process.env.CLOUDFLARE_ACCOUNT_ID +
      "/ai/run/@cf/zai-org/glm-4.7-flash",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + process.env.CLOUDFLARE_AI_TOKEN,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        messages: [
          { role: "system", content: system },
          ...messages.map(message => ({
            role: message.role === "assistant" ? "assistant" : "user",
            content: String(message.content || "")
          }))
        ],
        max_tokens: maxOutputTokens,
        chat_template_kwargs: { enable_thinking: false },
        stream: false
      }),
      signal: AbortSignal.timeout(6500)
    }
  );

  const data = await response.json().catch(() => null);
  if (!response.ok || data?.success === false) {
    throw new Error("Cloudflare API error: " + response.status);
  }

  const result = data?.result || {};
  const choices = result.choices || data?.choices;
  const text = [
    result.response,
    result.output_text,
    choices?.[0]?.message?.content,
    choices?.[0]?.text
  ].find(value => typeof value === "string" && value.trim());

  if (!text) throw new Error("Cloudflare returned an empty response");
  return text.trim();
}

async function requestOpenAI(system, messages, maxOutputTokens) {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OpenAI API is not configured");
  }

  const model = process.env.OPENAI_MODEL || "gpt-6-luna";
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + process.env.OPENAI_API_KEY,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      instructions: system,
      input: messages.map(message => ({
        role: message.role === "assistant" ? "assistant" : "user",
        content: String(message.content || "")
      })),
      max_output_tokens: maxOutputTokens,
      reasoning: {
        effort: process.env.OPENAI_REASONING_EFFORT || "low"
      },
      store: false
    }),
    signal: AbortSignal.timeout(8000)
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error("OpenAI API error: " + response.status);
  }

  const text = data?.output_text ||
    data?.output?.flatMap(item => item.content || [])
      ?.filter(item => item.type === "output_text")
      ?.map(item => item.text || "")
      ?.join("\n");

  if (!text?.trim()) throw new Error("OpenAI returned an empty response");
  return text.trim();
}

const REQUESTERS = {
  gemini: requestGemini,
  cloudflare: requestCloudflare,
  openai: requestOpenAI
};

export async function generateAssistantText({
  system,
  messages,
  maxOutputTokens = 850
}) {
  const providers = getProviderOrder();
  const failures = [];

  for (const provider of providers) {
    try {
      const answer = await REQUESTERS[provider](
        system,
        messages,
        maxOutputTokens
      );
      return { answer, provider };
    } catch (error) {
      failures.push(provider + ": " + String(error?.message || "failed"));
      console.warn("Family AI provider failed:", provider, error?.name || "Error", String(error?.message || "").slice(0, 120));
    }
  }

  throw new Error("All configured AI providers failed: " + failures.join("; "));
}

export function getProviderStatus() {
  return {
    primary: process.env.FAMILY_AI_PRIMARY || "gemini",
    fallback: process.env.FAMILY_AI_FALLBACK ||
      ((process.env.FAMILY_AI_PRIMARY || "gemini") === "openai" ? "gemini" : "cloudflare"),
    openaiReady: Boolean(process.env.OPENAI_API_KEY),
    openaiModel: process.env.OPENAI_MODEL || "gpt-6-luna"
  };
}
