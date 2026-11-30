import { NextResponse } from "next/server";
import { createSeparation, token } from "@/lib/replicate";

export const dynamic = "force-dynamic";

/** Tells the UI whether stem separation is configured. */
export async function GET() {
  return NextResponse.json({
    enabled: Boolean(token() && process.env.BLOB_READ_WRITE_TOKEN),
    replicate: Boolean(token()),
    blob: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
  });
}

export async function POST(req: Request) {
  if (!token()) return NextResponse.json({ error: "REPLICATE_API_TOKEN is not set" }, { status: 501 });
  const { audioUrl } = await req.json().catch(() => ({}));
  if (typeof audioUrl !== "string" || !/^https:\/\//.test(audioUrl)) {
    return NextResponse.json({ error: "audioUrl required" }, { status: 400 });
  }
  try {
    const id = await createSeparation(audioUrl);
    return NextResponse.json({ id });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
