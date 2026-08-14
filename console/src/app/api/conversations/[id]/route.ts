import { NextResponse } from "next/server";
import { conversationStore, currentContext } from "@/lib/context";
import { resolveThread } from "@/lib/store";

/** Reject any conversation that is not this org's. Tenancy is checked here, not assumed. */
async function authorize(id: string) {
  const ctx = currentContext();
  const conversation = await conversationStore().getConversation(id);
  if (!conversation || conversation.orgId !== ctx.orgId) return null;
  return conversation;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const conversation = await authorize(id);
  if (!conversation) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const leafId = new URL(request.url).searchParams.get("leaf") ?? undefined;
  const messages = await conversationStore().listMessages(id);
  const { path, branches } = resolveThread(messages, leafId);

  return NextResponse.json({
    conversation,
    messages: path,
    branches: Object.fromEntries(branches),
  });
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!(await authorize(id))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const body = (await request.json()) as { title?: string };
  if (typeof body.title === "string" && body.title.trim()) {
    await conversationStore().renameConversation(id, body.title.trim());
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!(await authorize(id))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  await conversationStore().deleteConversation(id);
  return NextResponse.json({ ok: true });
}
