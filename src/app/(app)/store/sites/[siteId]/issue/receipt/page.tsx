import { notFound } from "next/navigation";
import { parseTakes, takesText } from "@/lib/rooms";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import { toDateInput, isBackdated } from "@/lib/issue-date";
import ReceiptClient from "./ReceiptClient";

export default async function ReceiptPage({
  params,
  searchParams,
}: {
  params:        Promise<{ siteId: string }>;
  searchParams?: Promise<{ groupId?: string }>;
}) {
  const { siteId }  = await params;
  const sp          = (await searchParams) ?? {};
  const groupId     = sp.groupId ?? "";

  const profile = await getCurrentProfile(); // auth check

  const site = await prisma.inventorySite.findUnique({
    where:  { id: siteId },
    select: { id: true, name: true },
  });
  if (!site) return notFound();

  if (!groupId) return notFound();

  const issues = await prisma.warehouseIssue.findMany({
    where:   { groupId, inventorySiteId: siteId },
    orderBy: { takenAt: "asc" },
    select: {
      id:               true,
      quantityTaken:    true,
      takenBy:          true,
      takenByContact:   true,
      takenByDepartment: true,
      authorizedBy:     true,
      purpose:          true,
      takenAt:          true,
      createdAt:        true,
      expectedReturnAt: true,
      status:           true,
      conditionAtIssue: true,   // ✅
      destinationName:  true,
      fromLocations:    true,
      inventoryItem: {
        select: {
          id:       true,
          name:     true,
          itemCode: true,
          itemType: true,
          unit:     true,
        },
      },
      lines: {
        select: {
          id:            true,             // ✅ needed for per-line delete
          assetInstance: {
            select: { entityCode: true, condition: true, location: true },
          },
        },
      },
    },
  });

  if (!issues.length) return notFound();

  const first = issues[0];

  // Approval (requests made since approvals started; older waybills have none).
  const request = await prisma.issueRequest.findUnique({
    where:  { groupId },
    select: { status: true, authorizerName: true, selfAuthorized: true, decidedAt: true, decidedByName: true, onBehalf: true, note: true, emailError: true },
  });
  const fmt = (d: Date) => d.toLocaleString("en-GB", { timeZone: "Africa/Accra", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const approval = request ? {
    status:         request.status,
    authorizerName: request.authorizerName,
    line: request.status === "PENDING"
      ? "Awaiting approval"
      : request.status === "QUERIED"
        ? `Queried by ${request.decidedByName ?? request.authorizerName}${request.decidedAt ? ` · ${fmt(request.decidedAt)}` : ""}`
        : request.selfAuthorized
          ? `Self-authorized · ${request.decidedAt ? fmt(request.decidedAt) : ""}`
          : request.onBehalf
            ? `Approved by ${request.decidedByName} for ${request.authorizerName} · ${request.decidedAt ? fmt(request.decidedAt) : ""}`
            : `Approved · ${request.decidedAt ? fmt(request.decidedAt) : ""}`,
    note:       request.status === "QUERIED" ? request.note : null,
    emailError: request.status === "PENDING" && !!request.emailError,
  } : null;

  // Build receipt rows — one per entity for tracked, one per issue for bulk
  const receiptRows: {
    issueId:     string;
    lineId:      string | null;
    description: string;
    itemCode:    string;
    quantity:    number;
    condition:   string;
    returnable:  boolean;
    destination: string;
    fromRoom:    string;
  }[] = [];

  for (const issue of issues) {
    if (issue.lines.length > 0) {
      for (const line of issue.lines) {
        receiptRows.push({
          issueId:     issue.id,
          lineId:      line.id,            // ✅ specific line for tracked items
          description: issue.inventoryItem.name,
          itemCode:    line.assetInstance.entityCode,
          quantity:    1,
          condition:   line.assetInstance.condition,
          returnable:  !!issue.expectedReturnAt,
          destination: issue.destinationName ?? "",
          fromRoom:    line.assetInstance.location ?? "",
        });
      }
    } else {
      receiptRows.push({
        issueId:     issue.id,
        lineId:      null,                 // ✅ null for bulk — delete whole issue
        description: issue.inventoryItem.name,
        itemCode:    issue.inventoryItem.itemCode ?? "",
        quantity:    issue.quantityTaken,
        condition:   (issue as any).conditionAtIssue ?? "",
        returnable:  !!issue.expectedReturnAt,
        destination: issue.destinationName ?? "",
        fromRoom:    takesText(parseTakes(issue.fromLocations)),
      });
    }
  }

  return (
    <ReceiptClient
      site={site}
      groupId={groupId}
      requesterName={first.takenBy}
      requesterContact={first.takenByContact ?? ""}
      department={first.takenByDepartment ?? ""}
      approval={approval}
      authorizedBy={first.authorizedBy ?? ""}
      purpose={first.purpose}
      date={first.takenAt.toLocaleDateString("en-GB")}
      dateInput={toDateInput(first.takenAt)}
      enteredOn={isBackdated(first.takenAt, first.createdAt) ? first.createdAt.toLocaleDateString("en-GB") : null}
      canEditDate={!!profile?.isMasterAdmin}
      rows={receiptRows}
    />
  );
}
