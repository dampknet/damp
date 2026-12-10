"use server";

import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import { logActivity } from "@/lib/activity";
import { revalidatePath } from "next/cache";
import { personName, seesAllRequests, sendApprovalEmail, sendQueriedEmail } from "@/lib/approvals";

type Result = { ok: boolean; message: string };

async function load(requestId: string) {
  return prisma.issueRequest.findUnique({
    where:  { id: String(requestId ?? "") },
    select: { id: true, groupId: true, status: true, authorizerId: true, authorizerName: true, requesterName: true, inventorySiteId: true,
              inventorySite: { select: { name: true } } },
  });
}

function refresh() {
  revalidatePath("/store/approvals");
  revalidatePath("/store/requests");
}

// The named authorizer approves; a logistics officer (or master admin) may approve on their behalf.
export async function approveRequest(requestId: string): Promise<Result> {
  const me = await getCurrentProfile();
  if (!me) return { ok: false, message: "Please sign in again." };
  const r = await load(requestId);
  if (!r) return { ok: false, message: "Request not found." };
  const mine   = r.authorizerId === me.id;
  const behalf = !mine && seesAllRequests(me);
  if (!mine && !behalf) return { ok: false, message: "Only the authorizer or the logistics officer can approve this." };
  if (r.status === "APPROVED") return { ok: true, message: "Already approved." };

  const done = await prisma.issueRequest.updateMany({
    where: { id: r.id, status: { in: ["PENDING", "QUERIED"] } },
    data:  { status: "APPROVED", decidedAt: new Date(), decidedByEmail: me.email, decidedByName: personName(me), onBehalf: behalf },
  });
  if (!done.count) return { ok: true, message: "Already approved." };

  await logActivity({
    type:       "SYSTEM_EVENT",
    title:      `Request approved: ${r.requesterName} (${r.inventorySite.name})`,
    details:    behalf
      ? `Approved by ${personName(me)} (${me.email}) on behalf of ${r.authorizerName}. Group: ${r.groupId}`
      : `Approved by ${personName(me)} (${me.email}). Group: ${r.groupId}`,
    actorEmail: me.email,
    entityType: "INVENTORY_SITE",
    entityId:   r.inventorySiteId,
  });
  refresh();
  return { ok: true, message: behalf ? `Approved on behalf of ${r.authorizerName}.` : "Approved." };
}

// Only the named authorizer can query. The items have already gone, so a query flags the waybill and
// tells the logistics officers, who decide what to do.
export async function queryRequest(requestId: string, reason: string): Promise<Result> {
  const me = await getCurrentProfile();
  if (!me) return { ok: false, message: "Please sign in again." };
  const note = String(reason ?? "").trim().slice(0, 500);
  if (!note) return { ok: false, message: "Say why you are querying it." };
  const r = await load(requestId);
  if (!r) return { ok: false, message: "Request not found." };
  if (r.authorizerId !== me.id) return { ok: false, message: "Only the named authorizer can query this request." };

  const done = await prisma.issueRequest.updateMany({
    where: { id: r.id, status: "PENDING" },
    data:  { status: "QUERIED", decidedAt: new Date(), decidedByEmail: me.email, decidedByName: personName(me), note },
  });
  if (!done.count) return { ok: false, message: "This request has already been decided." };

  await logActivity({
    type:       "SYSTEM_EVENT",
    title:      `Request queried: ${r.requesterName} (${r.inventorySite.name})`,
    details:    `Queried by ${personName(me)} (${me.email}). Reason: ${note}. Group: ${r.groupId}`,
    actorEmail: me.email,
    entityType: "INVENTORY_SITE",
    entityId:   r.inventorySiteId,
  });
  await sendQueriedEmail(r.id);
  refresh();
  return { ok: true, message: "Queried. The logistics officer has been told." };
}

// Logistics officer: email the authorizer again.
export async function remindRequest(requestId: string): Promise<Result> {
  const me = await getCurrentProfile();
  if (!seesAllRequests(me)) return { ok: false, message: "Only the logistics officer can send reminders." };
  const r = await load(requestId);
  if (!r) return { ok: false, message: "Request not found." };
  if (r.status !== "PENDING") return { ok: false, message: "This request is no longer waiting." };
  const res = await sendApprovalEmail(r.id, true);
  if (res.ok) {
    await logActivity({
      type:       "SYSTEM_EVENT",
      title:      `Approval reminder sent: ${r.authorizerName}`,
      details:    `Reminder for ${r.requesterName}'s request at ${r.inventorySite.name}, sent by ${me!.email}. Group: ${r.groupId}`,
      actorEmail: me!.email,
      entityType: "INVENTORY_SITE",
      entityId:   r.inventorySiteId,
    });
  }
  refresh();
  return res.ok ? { ok: true, message: `Reminder sent to ${r.authorizerName}.` } : res;
}
