import { prisma } from "@/lib/prisma";
import { logActivity } from "@/lib/activity";
import { notify } from "@/lib/notifications";
import type { EquipmentCondition, Prisma } from "@prisma/client";
import { cleanRoom, isTrackedItem, parseTakes } from "@/lib/rooms";
import { addToRoom } from "@/lib/rooms-db";
import { addToCondition, refreshStatus } from "@/lib/conditions-db";

// Issued = used at the destination + returned to the store + still out.
// This file is the ONLY place that puts returned items back into stock.

export const CONDITIONS: EquipmentCondition[] = ["NEW", "UNUSED", "USED", "FAULTY"];

// A returnable item fully used at the destination is closed with this in returnedBy (nothing will come back).
export const KEPT_AT_SITE = "Kept at site";
const isCondition = (c: unknown): c is EquipmentCondition => typeof c === "string" && (CONDITIONS as string[]).includes(c);

const issueSelect = {
  id: true, groupId: true, inventorySiteId: true, quantityTaken: true, quantityUsed: true, quantityReturned: true,
  takenBy: true, conditionAtIssue: true, status: true, deliveryStatus: true, destinationName: true, destinationSiteId: true, expectedReturnAt: true,
  fromLocations: true,
  inventoryItem: { select: { id: true, name: true, itemCode: true, itemType: true, typeId: true, subTypeId: true, manufacturer: true, model: true, location: true, unit: true, uncountable: true, condition: true, typeRef: { select: { tracked: true } } } },
  inventorySite: { select: { name: true } },
  lines: { select: { id: true, usedAt: true, returnedAt: true, assetInstance: { select: { id: true, entityCode: true, condition: true, location: true } } } },
} satisfies Prisma.WarehouseIssueSelect;

export type IssueForReturn = Prisma.WarehouseIssueGetPayload<{ select: typeof issueSelect }>;

export function loadIssueForReturn(issueId: string) {
  return prisma.warehouseIssue.findUnique({ where: { id: issueId }, select: issueSelect });
}

export const isTracked = (i: IssueForReturn) => i.lines.length > 0;

// Units that can still come back: for tracked items, units not installed and not yet returned.
export function returnableLines(i: IssueForReturn) {
  return i.lines.filter((l) => !l.usedAt && !l.returnedAt);
}

export function outstandingQty(i: IssueForReturn) {
  if (isTracked(i)) return returnableLines(i).length;
  return Math.max(0, i.quantityTaken - (i.quantityUsed ?? 0) - i.quantityReturned);
}

// Default condition for returned leftovers: the condition they had when issued.
export function defaultReturnCondition(i: IssueForReturn): EquipmentCondition {
  return isCondition(i.conditionAtIssue) ? i.conditionAtIssue : i.inventoryItem.condition;
}

// Room a bulk return goes back into by default: the (largest) room it was taken from.
export function defaultReturnRoom(i: IssueForReturn): string {
  return parseTakes(i.fromLocations).find((t) => t.location)?.location ?? "";
}

export type ReceiveInput = {
  issueId:    string;
  returnedBy: string;
  note?:      string | null;
  // bulk items
  quantity?:  number;
  condition?: EquipmentCondition;
  // tracked items: which units came back, and their condition
  units?:     { lineId: string; condition: EquipmentCondition }[];
  // Room it goes back into. Bulk: undefined = where it was taken from, "" = no location.
  // Units: undefined or "" = each unit back to the room it came from.
  location?:  string;
};

export type ReceiveResult =
  | { ok: true; units: number; item: string; siteName: string; destination: string | null; settled: boolean;
      issueId: string; warehouseId: string; returnId: string; unit: string; conditions: EquipmentCondition[]; note: string | null }
  | { ok: false; message: string };

export async function receiveReturn(input: ReceiveInput, actorEmail: string): Promise<ReceiveResult> {
  const issue = await loadIssueForReturn(input.issueId);
  if (!issue) return { ok: false, message: "Issued item not found." };

  const returnedBy = String(input.returnedBy ?? "").trim().slice(0, 120);
  if (!returnedBy) return { ok: false, message: "Enter who brought the items back." };
  const note = String(input.note ?? "").trim().slice(0, 500) || null;

  const tracked = isTracked(issue);
  const item    = issue.inventoryItem;

  // What exactly is coming back?
  let qty = 0;
  let units: { line: IssueForReturn["lines"][number]; condition: EquipmentCondition }[] = [];
  let bulkCondition: EquipmentCondition = defaultReturnCondition(issue);

  if (tracked) {
    const open = new Map(returnableLines(issue).map((l) => [l.id, l]));
    for (const u of input.units ?? []) {
      const line = open.get(u.lineId);
      if (!line) return { ok: false, message: "One of the selected units can't be returned (already returned or installed)." };
      if (!isCondition(u.condition)) return { ok: false, message: "Choose a condition for every unit." };
      units.push({ line, condition: u.condition });
      open.delete(u.lineId);
    }
    qty = units.length;
  } else {
    qty = Math.floor(Number(input.quantity));
    if (input.condition !== undefined) {
      if (!isCondition(input.condition)) return { ok: false, message: "Choose a valid condition." };
      bulkCondition = input.condition;
    }
  }

  const maxBack = outstandingQty(issue);
  if (!Number.isFinite(qty) || qty < 1) return { ok: false, message: "Enter how many came back (at least 1)." };
  if (qty > maxBack) return { ok: false, message: `Only ${maxBack} can come back for this item (issued ${issue.quantityTaken}${issue.quantityUsed != null ? `, used ${issue.quantityUsed}` : ""}${issue.quantityReturned ? `, already returned ${issue.quantityReturned}` : ""}).` };

  const now = new Date();

  // Rooms only matter for stock counted by quantity, or units.
  const usesRooms = !item.uncountable && !isTrackedItem(item);
  const room = input.location === undefined ? (usesRooms ? defaultReturnRoom(issue) : "") : cleanRoom(input.location);

  let returnId = "";
  await prisma.$transaction(async (tx) => {
    // Everything comes back onto the same item; its condition is recorded on the unit, or in the
    // item's split by condition (items counted by quantity).
    const targetFor = async (_condition: EquipmentCondition) => item.id;

    const addStock = async (itemId: string, n: number) => {
      if (item.uncountable) return;
      await tx.inventoryItem.update({ where: { id: itemId }, data: { quantity: { increment: n } } });
    };

    if (tracked) {
      for (const u of units) {
        const target = await targetFor(u.condition);
        await tx.assetInstance.update({
          where: { id: u.line.assetInstance.id },
          data:  { inventoryItemId: target, condition: u.condition, status: "AVAILABLE", ...(room ? { location: room } : {}) },
        });
        await tx.warehouseIssueLine.update({ where: { id: u.line.id }, data: { returnedAt: now } });
        await addStock(target, 1);   // the unit was taken off stock when issued; it only needs adding back
        // Item counted by quantity whose unit code was scanned: its room count goes up too.
        if (usesRooms) await addToRoom(tx, target, 1, room || u.line.assetInstance.location);
      }
    } else {
      const target = await targetFor(bulkCondition);
      await addStock(target, qty);
      if (!item.uncountable) await addToCondition(tx, target, qty, bulkCondition);
      if (usesRooms) await addToRoom(tx, target, qty, room);
    }
    if (!item.uncountable) await refreshStatus(tx, item.id);

    const returnedTotal = issue.quantityReturned + qty;
    const settled       = (issue.quantityUsed ?? 0) + returnedTotal >= issue.quantityTaken;
    const nothingUsed   = (issue.quantityUsed ?? 0) === 0 && returnedTotal >= issue.quantityTaken;

    await tx.warehouseIssue.update({
      where: { id: issue.id },
      data: {
        quantityReturned: returnedTotal,
        // A returnable issue closes once everything is accounted for.
        ...(settled && issue.status === "OPEN" ? { status: "RETURNED", returnedAt: now, returnedBy, returnNote: note } : {}),
        // Everything came back and nothing was used: there is nothing left to deliver.
        ...(nothingUsed && issue.deliveryStatus && issue.deliveryStatus !== "RETURNED" ? { deliveryStatus: "RETURNED" } : {}),
      },
    });

    const created = await tx.issueReturn.create({
      select: { id: true },
      data: {
        warehouseIssueId: issue.id,
        quantity:         qty,
        condition:        tracked ? units[0].condition : bulkCondition,
        entityCodes:      units.map((u) => u.line.assetInstance.entityCode),
        returnedBy,
        receivedBy:       actorEmail,
        note,
      },
    });
    returnId = created.id;
  }, { timeout: 30000 });

  const settledNow = (issue.quantityUsed ?? 0) + issue.quantityReturned + qty >= issue.quantityTaken;
  return {
    ok: true, units: qty, item: item.name, siteName: issue.inventorySite.name, destination: issue.destinationName, settled: settledNow,
    issueId: issue.id, warehouseId: issue.inventorySiteId, returnId, unit: item.unit || "pcs",
    conditions: [...new Set(tracked ? units.map((u) => u.condition) : [bulkCondition])], note,
  };
}

export type ReturnDone = Extract<ReceiveResult, { ok: true }>;

const COND_LABEL: Record<EquipmentCondition, string> = { NEW: "New", UNUSED: "Unused", USED: "Used", FAULTY: "Faulty" };

// Receive several returns in one go. Each item is saved on its own, so one bad item doesn't block the rest.
export async function receiveReturnsBatch(inputs: ReceiveInput[], actorEmail: string) {
  const done: ReturnDone[] = [];
  const failed: string[] = [];
  for (const input of inputs) {
    const r = await receiveReturn(input, actorEmail);
    if (r.ok) { done.push(r); continue; }
    const row = await prisma.warehouseIssue.findUnique({ where: { id: input.issueId }, select: { inventoryItem: { select: { name: true } } } });
    failed.push(`${row?.inventoryItem.name ?? "Item"}: ${r.message}`);
  }
  return { done, failed };
}

// Activity log + ONE bell notification (so one email per recipient) per warehouse for a batch of returns.
// Server-only; not callable from the browser.
export async function recordReturnsBatchEffects(done: ReturnDone[], returnedBy: string, actorEmail: string) {
  const byWarehouse = new Map<string, ReturnDone[]>();
  for (const r of done) byWarehouse.set(r.warehouseId, [...(byWarehouse.get(r.warehouseId) ?? []), r]);

  for (const [warehouseId, rows] of byWarehouse) {
    const siteName = rows[0].siteName;
    const places   = [...new Set(rows.map((r) => r.destination).filter(Boolean))] as string[];
    const from     = places.length ? ` from ${places.join(", ")}` : "";
    const units    = rows.reduce((s, r) => s + r.units, 0);
    const one      = rows.length === 1;
    const notes    = rows.filter((r) => r.note).map((r) => (one ? r.note! : `${r.item}: ${r.note}`)).join("; ");
    const summary  = rows.map((r) => `${r.units} × ${r.item}`).join(", ");
    const title    = one
      ? `${rows[0].units} × ${rows[0].item} returned to ${siteName}${from}`
      : `${units} units (${rows.length} items) returned to ${siteName}${from}`;

    await logActivity({
      type:       "INVENTORY_EQUIPMENT_RETURNED",
      title:      `Returned: ${summary} to ${siteName}${from}`.slice(0, 300),
      details:    `Brought back by ${returnedBy}. Received by ${actorEmail}.${notes ? ` Note: ${notes}.` : ""}${rows.every((r) => r.settled) ? " Fully accounted for." : ""}`,
      actorEmail,
      entityType: "INVENTORY_ITEM",
      entityId:   one ? rows[0].issueId : null,
    });
    await notify({
      type:       "ITEM_RETURNED",
      title,
      body:       `${one ? "" : `${summary}. `}Brought back by ${returnedBy}.${notes ? ` Note: ${notes}` : ""}`,
      link:       `/store/sites/${warehouseId}/issues`,
      actorEmail,
      siteIds:    [warehouseId],
      details: {
        items: rows.map((r) => ({ name: r.item, qty: `${r.units} ${r.unit} · ${r.conditions.map((c) => COND_LABEL[c]).join(", ")}` })),
        rows: [
          ["Returned to", siteName],
          ["Coming back from", places.join(", ") || null],
          ["Brought back by", returnedBy],
          ["Note", notes || null],
        ],
        actorLabel: "Received by",
      },
    });
  }
}
