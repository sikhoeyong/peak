import { NextRequest, NextResponse } from "next/server";
import { CHAT_REQUEST_TYPES, ChatRequestTypeKey, fetchChatTrends } from "@/lib/trends";

const VALID_REQUEST_TYPES = new Set(CHAT_REQUEST_TYPES.map((t) => t.key));

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const start = searchParams.get("start");
  const end = searchParams.get("end");
  const requestTypeParam = searchParams.get("requestType");
  const requestTypes = requestTypeParam ? requestTypeParam.split(",").filter(Boolean) : [];

  if (!start || !end) {
    return NextResponse.json({ error: "start and end query params are required (YYYY-MM-DD)" }, { status: 400 });
  }
  const invalid = requestTypes.filter((t) => !VALID_REQUEST_TYPES.has(t as ChatRequestTypeKey));
  if (invalid.length > 0) {
    return NextResponse.json({ error: `Invalid requestType: ${invalid.join(", ")}` }, { status: 400 });
  }

  try {
    const rows = await fetchChatTrends(start, end, requestTypes as ChatRequestTypeKey[]);
    return NextResponse.json({ rows });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
