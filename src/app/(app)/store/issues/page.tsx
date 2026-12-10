import { accessOf, storeFilter, canEditStore } from "@/lib/access";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import GlobalIssueLogClient from "./GlobalIssueLogClient";
import { TYPE_NAMES } from "@/lib/item-types";

type SearchParams = {
  q?:      string;
  status?: "ALL" | "OPEN" | "RETURNED";
  type?:   string;
};

export default async function GlobalIssueLogPage({
  searchParams,
}: {
  searchParams?: Promise<SearchParams>;
}) {
  const sp     = (await searchParams) ?? {};
  const q      = (sp.q      ?? "").trim();
  const status = (sp.status ?? "ALL") as "ALL" | "OPEN" | "RETURNED";
  const typeRaw = sp.type ?? "ALL";

  const profile = await getCurrentProfile();
  const role    = profile?.role ?? "VIEWER";
  const canEdit = role === "ADMIN" || role === "EDITOR";
  const W       = storeFilter(accessOf(profile)); // warehouses this user may see

  const rawIssues = await prisma.warehouseIssue.findMany({
    where: {
      inventorySiteId: W,
      AND: [
        q ? {
          OR: [
            { takenBy:        { contains: q, mode: "insensitive" } },
            { takenByContact: { contains: q, mode: "insensitive" } },
            { purpose:        { contains: q, mode: "insensitive" } },
            { authorizedBy:   { contains: q, mode: "insensitive" } },
            { inventorySite:  { name: { contains: q, mode: "insensitive" } } },
            { inventoryItem:  { name: { contains: q, mode: "insensitive" } } },
            { inventoryItem:  { itemCode: { contains: q, mode: "insensitive" } } },
            {
              lines: {
                some: {
                  assetInstance: { entityCode: { contains: q, mode: "insensitive" } },
                },
              },
            },
          ],
        } : {},
        status !== "ALL" ? { status } : {},
        typeRaw !== "ALL" ? { inventoryItem: { typeId: typeRaw } } : {},
      ],
    },
    orderBy: { takenAt: "desc" },
    select: {
      id:               true,
      groupId:          true,
      quantityTaken:    true,
      takenBy:          true,
      takenByContact:   true,
      authorizedBy:     true,
      purpose:          true,
      takenAt:          true,
      expectedReturnAt: true,
      returnedAt:       true,
      returnedBy:       true,
      returnNote:       true,
      status:           true,
      quantityUsed:     true,
      quantityReturned: true,
      destinationName:  true,
      inventoryItem: {
        select: {
          id:       true,
          name:     true,
          itemType: true,
          ...TYPE_NAMES,
          itemCode: true,
          unit:     true,
        },
      },
      inventorySite: {
        select: { id: true, name: true },
      },
      lines: {
        select: {
          id: true,
          usedAt:     true,
          returnedAt: true,
          assetInstance: {
            select: { id: true, entityCode: true, condition: true },
          },
        },
      },
    },
  });

  const groupMap = new Map<string, typeof rawIssues>();
  for (const issue of rawIssues) {
    const key = issue.groupId ?? issue.id;
    if (!groupMap.has(key)) groupMap.set(key, []);
    groupMap.get(key)!.push(issue);
  }

  // Approval status per waybill (waybills from before approvals have none).
  const approvalOf = new Map((await prisma.issueRequest.findMany({
    where:  { groupId: { in: [...groupMap.keys()] } },
    select: { groupId: true, status: true },
  })).map((r) => [r.groupId, r.status]));

  const trips = Array.from(groupMap.entries()).map(([groupId, issues]) => ({
    groupId,
    approval:       approvalOf.get(groupId) ?? null,
    takenBy:        issues[0].takenBy,
    takenByContact: issues[0].takenByContact,
    authorizedBy:   issues[0].authorizedBy,
    purpose:        issues[0].purpose,
    takenAt:        issues[0].takenAt,
    siteName:       issues[0].inventorySite.name,
    siteId:         issues[0].inventorySite.id,
    canEdit:        canEditStore(profile, issues[0].inventorySite.id), // editor role + full access to that warehouse
    status: (() => {
      const returnable = issues.filter((i) => !!i.expectedReturnAt);
      if (returnable.length === 0) return "CLOSED";
      if (returnable.every((i) => i.status === "RETURNED")) return "CLOSED";
      if (returnable.some((i) => i.status === "RETURNED")) return "PARTIAL";
      return "OPEN";
    })(),
    items:          issues,
  }));

  const [openCount, returnedCount, equipmentCount, othersCount] = await Promise.all([
    prisma.warehouseIssue.count({ where: { status: "OPEN", inventorySiteId: W } }),
    prisma.warehouseIssue.count({ where: { status: "RETURNED", inventorySiteId: W } }),
    prisma.warehouseIssue.count({ where: { inventorySiteId: W, inventoryItem: { typeRef: { is: { tracked: true } } } } }),
    prisma.warehouseIssue.count({
      where: {
        inventorySiteId: W,
        inventoryItem: { typeRef: { is: { tracked: false } } },
      },
    }),
  ]);

  return (
    <GlobalIssueLogClient
      role={role}
      canEdit={canEdit}
      q={q}
      status={status}
      type={typeRaw}
      summary={{ openCount, returnedCount, equipmentCount, othersCount }}
      trips={trips as any}
      typeOptions={await prisma.itemType.findMany({ where: { parentId: null }, orderBy: { name: "asc" }, select: { id: true, name: true } })}
    />
  );
}
