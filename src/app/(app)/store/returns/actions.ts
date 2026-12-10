"use server";

import { storeEditor } from "@/lib/access";
import { revalidatePath }   from "next/cache";
import {
  loadIssueForReturn, receiveReturnsBatch, returnableLines, outstandingQty, defaultReturnCondition, isTracked,
  recordReturnsBatchEffects, defaultReturnRoom, type ReceiveInput, type IssueForReturn,
} from "@/lib/returns";
import { isTrackedItem } from "@/lib/rooms";
import { warehouseRooms } from "@/lib/rooms-db";

export type ReturnDetails = {
  issueId:          string;
  itemName:         string;
  itemCode:         string | null;
  unit:             string;
  warehouse:        string;
  warehouseId:      string;
  takenBy:          string;
  destination:      string | null;
  returnable:       boolean;
  quantityTaken:    number;
  quantityUsed:     number | null;
  quantityReturned: number;
  outstanding:      number;
  tracked:          boolean;
  defaultCondition: string;
  units:            { lineId: string; entityCode: string; condition: string; location: string | null }[];
  // Rooms of the warehouse: where it goes back to.
  roomMode:         "quantity" | "units" | "none";
  defaultRoom:      string;
  rooms:            string[];
};

function toDetails(i: IssueForReturn, rooms: string[]): ReturnDetails {
  const item = i.inventoryItem;
  return {
    issueId:          i.id,
    itemName:         i.inventoryItem.name,
    itemCode:         i.inventoryItem.itemCode ?? null,
    unit:             i.inventoryItem.unit || "pcs",
    warehouse:        i.inventorySite.name,
    warehouseId:      i.inventorySiteId,
    takenBy:          i.takenBy,
    destination:      i.destinationName,
    returnable:       !!i.expectedReturnAt,
    quantityTaken:    i.quantityTaken,
    quantityUsed:     i.quantityUsed,
    quantityReturned: i.quantityReturned,
    outstanding:      outstandingQty(i),
    tracked:          isTracked(i),
    defaultCondition: defaultReturnCondition(i),
    units:            returnableLines(i).map((l) => ({ lineId: l.id, entityCode: l.assetInstance.entityCode, condition: l.assetInstance.condition, location: l.assetInstance.location })),
    roomMode:         item.uncountable ? "none" : isTrackedItem(item) ? (isTracked(i) ? "units" : "none") : "quantity",
    defaultRoom:      defaultReturnRoom(i),
    rooms,
  };
}

// Details for the "Receive returned items" window (one item).
export async function getReturnDetails(issueId: string): Promise<ReturnDetails | { error: string }> {
  const i = await loadIssueForReturn(String(issueId ?? ""));
  if (!i) return { error: "Issued item not found." };
  // Returns go back into that warehouse: editor role + full access there.
  if (!(await storeEditor(i.inventorySiteId))) return { error: "You don't have edit access to the warehouse this came from." };
  return toDetails(i, await warehouseRooms(i.inventorySiteId));
}

// Details for the bulk return window: only items that still have something out and that this user may receive.
export async function getReturnDetailsMany(issueIds: string[]): Promise<{ items: ReturnDetails[]; skipped: number }> {
  const ids = [...new Set((Array.isArray(issueIds) ? issueIds : []).map(String))].slice(0, 300);
  const items: ReturnDetails[] = [];
  let skipped = 0;
  const allowed = new Map<string, boolean>();
  const roomsOf = new Map<string, string[]>();
  for (const id of ids) {
    const i = await loadIssueForReturn(id);
    if (!i || outstandingQty(i) < 1) continue;
    if (!allowed.has(i.inventorySiteId)) allowed.set(i.inventorySiteId, !!(await storeEditor(i.inventorySiteId)));
    if (!allowed.get(i.inventorySiteId)) { skipped++; continue; }
    if (!roomsOf.has(i.inventorySiteId)) roomsOf.set(i.inventorySiteId, await warehouseRooms(i.inventorySiteId));
    items.push(toDetails(i, roomsOf.get(i.inventorySiteId)!));
  }
  return { items, skipped };
}

function revalidateReturns(rows: { warehouseId: string }[]) {
  for (const w of new Set(rows.map((r) => r.warehouseId))) {
    revalidatePath(`/store/sites/${w}/issues`);
    revalidatePath(`/store/sites/${w}`);
    revalidatePath(`/store/sites/${w}/issue/receipt`);
  }
  revalidatePath("/store/returns");
  revalidatePath("/store/deliveries");
  revalidatePath("/store/issues");
  revalidatePath("/store/checkouts");
  revalidatePath("/sites/[id]/store", "page");
}

export type BulkReturnLine = Omit<ReceiveInput, "returnedBy">;

// Store staff receive one or many items back into stock. One alert/email per warehouse, whatever the count.
export async function receiveReturnsAction(
  lines: BulkReturnLine[], returnedBy: string,
): Promise<{ ok: boolean; message: string; returnIds: string[] }> {
  const by = String(returnedBy ?? "").trim().slice(0, 120);
  if (!by) return { ok: false, message: "Enter who brought the items back.", returnIds: [] };
  const list = (Array.isArray(lines) ? lines : []).filter((l) => l && typeof l.issueId === "string").slice(0, 300);
  if (!list.length) return { ok: false, message: "Tick at least one item to return.", returnIds: [] };

  // Check access for every warehouse first; nothing is saved if one is not allowed.
  let actor: { email: string } | null = null;
  const seen = new Map<string, string>();
  for (const l of list) {
    const issue = await loadIssueForReturn(l.issueId);
    if (!issue) return { ok: false, message: "One of the items was not found — refresh and try again.", returnIds: [] };
    if (!seen.has(issue.inventorySiteId)) {
      const me = await storeEditor(issue.inventorySiteId);
      if (!me) return { ok: false, message: `You don't have edit access to ${issue.inventorySite.name}.`, returnIds: [] };
      seen.set(issue.inventorySiteId, me.email);
      actor = me;
    }
  }

  const { done, failed } = await receiveReturnsBatch(list.map((l) => ({ ...l, returnedBy: by })), actor!.email);
  if (done.length) await recordReturnsBatchEffects(done, by, actor!.email);
  revalidateReturns(done);

  const units = done.reduce((s, r) => s + r.units, 0);
  return {
    ok:        failed.length === 0,
    returnIds: done.map((r) => r.returnId),
    message:   (done.length ? `${units} unit${units === 1 ? "" : "s"} of ${done.length} item${done.length === 1 ? "" : "s"} received back into stock.` : "Nothing was returned.")
      + (failed.length ? ` Not returned: ${failed.join("; ")}` : ""),
  };
}

// One item (older window) — same engine.
export async function receiveReturnAction(input: ReceiveInput): Promise<{ ok: boolean; message: string }> {
  const { returnedBy, ...line } = input ?? ({} as ReceiveInput);
  const res = await receiveReturnsAction([line], returnedBy);
  return { ok: res.ok, message: res.message };
}
