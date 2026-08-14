import { NextResponse } from "next/server";
import { conversationStore, currentContext } from "@/lib/context";

export async function GET() {
  const ctx = currentContext();
  const conversations = await conversationStore().listConversations(
    ctx.orgId,
    ctx.userId,
  );
  return NextResponse.json({ conversations });
}

export async function POST() {
  const ctx = currentContext();
  const conversation = await conversationStore().createConversation({
    orgId: ctx.orgId,
    userId: ctx.userId,
  });
  return NextResponse.json({ conversation }, { status: 201 });
}
