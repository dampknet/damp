import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";

// Requests shown on "My approvals" and "All requests".
export type RequestRow = {
  id:             string;
  groupId:        string;
  siteId:         string;
  siteName:       string;
  requester:      string;
  contact:        string;
  department:     string;
  purpose:        string;
  destination:    string;
  requestedAt:    string;   // ISO
  enteredBy:      string;
  items:          { name: string; qty: string }[];
  authorizerId:   string | null;
  authorizerName: string;
  status:         "PENDING" | "APPROVED" | "QUERIED";
  selfAuthorized: boolean;
  onBehalf:       boolean;
  decidedAt:      string | null;
  decidedByName:  string | null;
  note:           string | null;
  reminderCount:  number;
  lastReminderAt: string | null;
  emailError:     string | null;
};

export async function loadRequests(where: Prisma.IssueRequestWhereInput, take = 300): Promise<RequestRow[]> {
  const requests = await prisma.issueRequest.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take,
    include: { inventorySite: { select: { name: true } } },
  });
  if (!requests.length) return [];

  const issues = await prisma.warehouseIssue.findMany({
    where:   { groupId: { in: requests.map((r) => r.groupId) } },
    orderBy: { createdAt: "asc" },
    select: {
      groupId: true, quantityTaken: true, takenBy: true, takenByContact: true, takenByDepartment: true,
      purpose: true, takenAt: true, destinationName: true,
      inventoryItem: { select: { name: true, unit: true, uncountable: true } },
    },
  });
  const byGroup = new Map<string, typeof issues>();
  for (const i of issues) {
    const list = byGroup.get(i.groupId ?? "") ?? [];
    list.push(i);
    byGroup.set(i.groupId ?? "", list);
  }

  return requests.map((r) => {
    const lines = byGroup.get(r.groupId) ?? [];
    const first = lines[0];
    return {
      id:             r.id,
      groupId:        r.groupId,
      siteId:         r.inventorySiteId,
      siteName:       r.inventorySite.name,
      requester:      first?.takenBy ?? r.requesterName,
      contact:        first?.takenByContact ?? "",
      department:     first?.takenByDepartment ?? "",
      purpose:        first?.purpose ?? "",
      destination:    [...new Set(lines.map((l) => l.destinationName).filter(Boolean))].join(", "),
      requestedAt:    (first?.takenAt ?? r.createdAt).toISOString(),
      enteredBy:      r.requestedBy ?? "",
      items:          lines.map((l) => ({
        name: l.inventoryItem.name,
        qty:  l.inventoryItem.uncountable ? "—" : `${l.quantityTaken} ${l.inventoryItem.unit || "pcs"}`,
      })),
      authorizerId:   r.authorizerId,
      authorizerName: r.authorizerName,
      status:         r.status,
      selfAuthorized: r.selfAuthorized,
      onBehalf:       r.onBehalf,
      decidedAt:      r.decidedAt?.toISOString() ?? null,
      decidedByName:  r.decidedByName,
      note:           r.note,
      reminderCount:  r.reminderCount,
      lastReminderAt: r.lastReminderAt?.toISOString() ?? null,
      emailError:     r.emailError,
    };
  }).filter((r) => r.items.length > 0); // whole waybill deleted → nothing left to approve
}
