import { NextResponse } from "next/server";
import { list, put } from "@vercel/blob";
import { getPrediction, token } from "@/lib/replicate";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ORDER = ["vocals", "guitar", "bass", "drums", "piano", "other"];

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!token()) return NextResponse.json({ error: "REPLICATE_API_TOKEN is not set" }, { status: 501 });
  const { id } = await ctx.params;
  if (!/^[a-z0-9]+$/i.test(id)) return NextResponse.json({ error: "bad id" }, { status: 400 });

  try {
    // Already copied to Blob?
    const prefix = `stems/${id}/`;
    const existing = await list({ prefix });
    if (existing.blobs.length) {
      const stems: Record<string, string> = {};
      for (const b of existing.blobs) stems[b.pathname.slice(prefix.length).split(".")[0]] = b.url;
      return NextResponse.json({ status: "succeeded", stems: sortStems(stems) });
    }

    const p = await getPrediction(id);
    if (p.status !== "succeeded") return NextResponse.json({ status: p.status, progress: p.progress, error: p.error });

    // Replicate output files expire after an hour — keep a copy in Blob storage.
    const entries = await Promise.all(
      Object.entries(p.stems).map(async ([name, url]) => {
        const res = await fetch(url);
        if (!res.ok || !res.body) throw new Error(`Could not fetch ${name} stem`);
        const ext = (url.split("?")[0].split(".").pop() || "mp3").toLowerCase();
        const blob = await put(`${prefix}${name}.${ext}`, res.body, {
          access: "public",
          addRandomSuffix: false,
          allowOverwrite: true,
          contentType: ext === "wav" ? "audio/wav" : ext === "flac" ? "audio/flac" : "audio/mpeg",
        });
        return [name, blob.url] as const;
      }),
    );
    return NextResponse.json({ status: "succeeded", stems: sortStems(Object.fromEntries(entries)) });
  } catch (e) {
    return NextResponse.json({ status: "failed", error: (e as Error).message }, { status: 502 });
  }
}

function sortStems(s: Record<string, string>) {
  const keys = Object.keys(s).sort((a, b) => (ORDER.indexOf(a) + 99) % 99 - (ORDER.indexOf(b) + 99) % 99);
  return Object.fromEntries(keys.map((k) => [k, s[k]]));
}
