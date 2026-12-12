// Downloads the pinned speech recognition files the CLI's transcription needs (~640 MB) into
// src-tauri/asr-models/ (git-ignored, not matched by the app's bundle resource glob, so the
// installer is unchanged). Run with `pnpm fetch-asr-model`. Files already in place with the right
// checksum are skipped; CI doesn't run this. All sources are public, no token.
//
// Pins live here and in src-tauri/core/src/asr.rs (a core test keeps them in step):
// - parakeet/: istupakov/parakeet-tdt-0.6b-v3-onnx at a fixed revision (int8 encoder and
//   decoder/joint, vocabulary, config), plus nemo128.onnx, the NeMo 128-bin mel front end taken
//   from the onnx-asr 0.13.0 wheel (the reference pipeline's preprocessor; the copy in the
//   Hugging Face repo is an older, different graph);
// - silero_vad_v6.onnx: from the faster-whisper 1.2.1 tag, the version that made the reference chunks.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const HF = "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/37d4d29d83df16abf009c99a940e649ee9116828";
const WHEEL = {
  url: "https://files.pythonhosted.org/packages/b4/80/ae4dee0244d9053631764e3ee52493432c54e181fd37d777951329f39c30/onnx_asr-0.13.0-py3-none-any.whl",
  sha256: "086b6b8caf6986e23d80a992dec4066e4427df315345a0bb0f342002861141cd",
};

type Source = { url: string } | { wheelMember: string };
interface Pin {
  path: string; // relative to asr-models/
  sha256: string;
  source: Source;
}

const PINS: Pin[] = [
  { path: "parakeet/encoder-model.int8.onnx", sha256: "6139d2fa7e1b086097b277c7149725edbab89cc7c7ae64b23c741be4055aff09", source: { url: `${HF}/encoder-model.int8.onnx` } },
  { path: "parakeet/decoder_joint-model.int8.onnx", sha256: "eea7483ee3d1a30375daedc8ed83e3960c91b098812127a0d99d1c8977667a70", source: { url: `${HF}/decoder_joint-model.int8.onnx` } },
  { path: "parakeet/vocab.txt", sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d", source: { url: `${HF}/vocab.txt` } },
  { path: "parakeet/config.json", sha256: "666903c76b9798caf2c210afd4f6cd60b08a8dbf9800ec8d7a3bc0d2148ac466", source: { url: `${HF}/config.json` } },
  { path: "parakeet/nemo128.onnx", sha256: "52a876971ab68a567d3654ae5790234601146ca2808381204e00fdc5b99a3c07", source: { wheelMember: "onnx_asr/preprocessors/data/nemo128.onnx" } },
  {
    path: "silero_vad_v6.onnx",
    sha256: "4cbf549b8326f60f80f2536d9eefeb450a9abe83365a098031c89719f1be17d2",
    source: { url: "https://raw.githubusercontent.com/SYSTRAN/faster-whisper/v1.2.1/faster_whisper/assets/silero_vad_v6.onnx" },
  },
];

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "src-tauri", "asr-models");

function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

async function download(url: string): Promise<Buffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status} ${res.statusText}`);
  return Buffer.from(await res.arrayBuffer());
}

/** One file out of a zip (a wheel): reads the central directory, inflates the entry. */
function unzipMember(zip: Buffer, name: string): Buffer {
  let eocd = zip.length - 22;
  while (eocd >= 0 && zip.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("not a zip file");
  let pos = zip.readUInt32LE(eocd + 16);
  for (let n = zip.readUInt16LE(eocd + 10); n > 0; n--) {
    const method = zip.readUInt16LE(pos + 10);
    const size = zip.readUInt32LE(pos + 20);
    const nameLen = zip.readUInt16LE(pos + 28);
    const extraLen = zip.readUInt16LE(pos + 30);
    const commentLen = zip.readUInt16LE(pos + 32);
    const local = zip.readUInt32LE(pos + 42);
    if (zip.toString("utf8", pos + 46, pos + 46 + nameLen) === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const raw = zip.subarray(start, start + size);
      if (method === 0) return raw;
      if (method === 8) return inflateRawSync(raw);
      throw new Error(`${name}: unsupported zip method ${method}`);
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`${name} not in the zip`);
}

function verified(data: Buffer, expected: string, what: string): Buffer {
  const hash = sha256(data);
  if (hash !== expected) throw new Error(`${what}: checksum mismatch: expected ${expected}, got ${hash}`);
  return data;
}

async function main() {
  let wheel: Buffer | undefined;
  for (const pin of PINS) {
    const output = join(outDir, pin.path);
    if (existsSync(output) && sha256(readFileSync(output)) === pin.sha256) {
      console.log(`${pin.path} already in place`);
      continue;
    }
    let data: Buffer;
    if ("url" in pin.source) {
      console.log(`downloading ${pin.path}`);
      data = verified(await download(pin.source.url), pin.sha256, pin.path);
    } else {
      wheel ??= verified(await download(WHEEL.url), WHEEL.sha256, "onnx-asr wheel");
      console.log(`extracting ${pin.path} from the onnx-asr wheel`);
      data = verified(unzipMember(wheel, pin.source.wheelMember), pin.sha256, pin.path);
    }
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(`${output}.tmp`, data);
    renameSync(`${output}.tmp`, output);
  }
  console.log(`ASR models ready in ${outDir}`);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
