import { put } from "@vercel/blob";

const PREFIX = "silero/v5-cis-base/";
const FILES = {
  "predictor.onnx": ["models/predictor.onnx", "application/octet-stream"],
  "acoustic.onnx": ["models/acoustic.onnx", "application/octet-stream"],
  "vocoder.onnx": ["models/vocoder.onnx", "application/octet-stream"],
  "bert.onnx": ["models/bert.onnx", "application/octet-stream"],
  "stress.json": ["models/stress.json", "application/json"],
  "stress.bin": ["models/stress.bin", "application/octet-stream"],
  "tts-meta.json": ["models/tts-meta.json", "application/json"],
  "ort.wasm.min.js": ["vendor/ort.wasm.min.js", "text/javascript"],
  "ort-wasm-simd-threaded.mjs": ["vendor/ort-wasm-simd-threaded.mjs", "text/javascript"],
  "ort-wasm-simd-threaded.wasm": ["vendor/ort-wasm-simd-threaded.wasm", "application/wasm"]
};

function trustedSourceBase(value) {
  try {
    const url = new URL(String(value || ""));
    if (
      url.protocol !== "https:" ||
      !/^sb-[a-z0-9-]+\.vercel\.run$/i.test(url.hostname) ||
      url.username ||
      url.password ||
      (url.pathname !== "/" && url.pathname !== "") ||
      url.search ||
      url.hash
    ) return null;
    return url.origin + "/";
  } catch {
    return null;
  }
}

export async function importSileroAsset(req, res) {
  const expected = String(process.env.SILERO_IMPORT_KEY || "");
  const supplied = String(req.headers["x-silero-import-key"] || "");
  if (!expected || supplied !== expected) return res.status(404).end();

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const asset = String(body.asset || "");
  const item = FILES[asset];
  if (!item) return res.status(400).json({ error: "Unknown asset" });

  const sourceBase = trustedSourceBase(body.sourceBase);
  if (!sourceBase) {
    return res.status(400).json({ error: "Invalid Silero source." });
  }

  try {
    const source = await fetch(new URL(item[0], sourceBase), {
      signal: AbortSignal.timeout(25000)
    });
    if (!source.ok || !source.body) {
      return res.status(502).json({ error: "Source unavailable", status: source.status });
    }

    const length = Number(source.headers.get("content-length") || 0);
    if (length > 250 * 1024 * 1024) {
      return res.status(413).json({ error: "Asset is too large." });
    }

    const blob = await put(PREFIX + asset, source.body, {
      access: "public",
      addRandomSuffix: false,
      contentType: item[1],
      cacheControlMaxAge: 31536000
    });

    return res.status(200).json({
      asset,
      url: blob.url,
      size: length || null
    });
  } catch (error) {
    console.error("Silero import failed:", asset, error?.name || "Error");
    return res.status(502).json({ error: "Could not import asset" });
  }
}
