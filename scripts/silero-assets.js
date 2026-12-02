import { list } from "@vercel/blob";

const PREFIX = "silero/v5-cis-base/";
const REQUIRED = {
  predictor: "predictor.onnx",
  acoustic: "acoustic.onnx",
  vocoder: "vocoder.onnx",
  bert: "bert.onnx",
  stressJson: "stress.json",
  stressBin: "stress.bin",
  ttsMeta: "tts-meta.json",
  ortJs: "ort.wasm.min.js",
  ortMjs: "ort-wasm-simd-threaded.mjs",
  ortWasm: "ort-wasm-simd-threaded.wasm"
};

export async function getSileroAssetManifest(req, res) {
  try {
    const result = await list({ prefix: PREFIX });
    const byName = new Map(
      result.blobs.map(blob => [blob.pathname.slice(PREFIX.length), blob.url])
    );
    const assetUrls = Object.fromEntries(
      Object.entries(REQUIRED).map(([key, filename]) => [key, byName.get(filename) || null])
    );

    return res.status(200).json({
      ready: Object.values(assetUrls).every(Boolean),
      assets: assetUrls
    });
  } catch (error) {
    console.error("Silero manifest failed:", error?.name || "Error");
    return res.status(503).json({
      ready: false,
      error: "Хранилище голосовой модели временно недоступно."
    });
  }
}
