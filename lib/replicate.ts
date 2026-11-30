// Minimal Replicate client for the Demucs separation model.

const API = "https://api.replicate.com/v1";
const MODEL = "ryan5453/demucs";
// Known version that supports htdemucs_6s (vocals, drums, bass, guitar, piano, other)
const FALLBACK_VERSION = "b26a4313b4d75983d60657f80dfa93b9beb354f6e4fa29ecd27ffe14d60117f6";

export const token = () => process.env.REPLICATE_API_TOKEN;

async function rep(path: string, init?: RequestInit) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json", ...(init?.headers ?? {}) },
    cache: "no-store",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.detail || body?.title || `Replicate error ${res.status}`);
  return body;
}

type Schema = Record<string, any>;

function enumOf(prop: Schema | undefined, schemas: Schema): string[] {
  if (!prop) return [];
  if (Array.isArray(prop.enum)) return prop.enum;
  const ref = prop.allOf?.[0]?.$ref ?? prop.$ref;
  if (typeof ref === "string") {
    const name = ref.split("/").pop()!;
    return schemas?.[name]?.enum ?? [];
  }
  return [];
}

/** Picks a model version and builds inputs that match its schema. */
async function resolveVersion(audio: string) {
  try {
    const model = await rep(`/models/${MODEL}`);
    const v = model?.latest_version;
    const schemas = v?.openapi_schema?.components?.schemas ?? {};
    const props = schemas?.Input?.properties ?? {};
    if (enumOf(props.model, schemas).includes("htdemucs_6s")) {
      const input: Record<string, unknown> = { audio, model: "htdemucs_6s" };
      if (props.output_format) input.output_format = "mp3";
      else if (props.format) input.format = "mp3";
      return { version: v.id as string, input };
    }
  } catch {
    /* fall through to the pinned version */
  }
  return { version: FALLBACK_VERSION, input: { audio, model: "htdemucs_6s", output_format: "mp3" } };
}

export async function createSeparation(audioUrl: string) {
  const { version, input } = await resolveVersion(audioUrl);
  const p = await rep(`/predictions`, { method: "POST", body: JSON.stringify({ version, input }) });
  return p.id as string;
}

export async function getPrediction(id: string) {
  const p = await rep(`/predictions/${encodeURIComponent(id)}`);
  // Demucs logs a tqdm progress bar — grab the last percentage
  const matches = typeof p.logs === "string" ? [...p.logs.matchAll(/(\d{1,3})%\|/g)] : [];
  const progress = matches.length ? Number(matches[matches.length - 1][1]) / 100 : null;
  const stems: Record<string, string> = {};
  if (p.status === "succeeded" && p.output) {
    if (Array.isArray(p.output)) {
      for (const url of p.output as string[]) {
        const name = url.split("/").pop()!.split(".")[0];
        stems[name] = url;
      }
    } else {
      for (const [k, v] of Object.entries(p.output as Record<string, unknown>)) {
        if (typeof v === "string" && v && !k.startsWith("no_")) stems[k] = v;
      }
    }
  }
  return { status: p.status as string, error: p.error as string | null, progress, stems };
}
