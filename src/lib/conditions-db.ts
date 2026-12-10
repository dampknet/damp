import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { getAutoInventoryStatus } from "@/lib/inventory-status";
import { CONDITION_LABEL, CONDITION_ORDER, isCondition, type Condition } from "@/lib/conditions";
import { isTrackedItem } from "@/lib/rooms";

// Stock per condition for items counted by quantity (see lib/conditions.ts).
// Rows hold only conditions other than the main one; the rest of the quantity is the main condition.

type Tx = Prisma.TransactionClient | typeof prisma;

async function load(tx: Tx, itemId: string) {
  const item = await tx.inventoryItem.findUnique({
    where:  { id: itemId },
    select: { id: true, name: true, quantity: true, condition: true, uncountable: true, itemType: true, typeRef: { select: { tracked: true } } },
  });
  if (!item) throw new Error("Item not found.");
  const rows = await tx.itemConditionStock.findMany({ where: { inventoryItemId: itemId } });
  return { item, rows };
}

const usesConditionRows = (item: { uncountable: boolean; itemType: string; typeRef?: { tracked: boolean } | null }) =>
  !item.uncountable && !isTrackedItem(item);

// Take stock out of one condition. Call BEFORE lowering the item's quantity.
export async function takeFromCondition(tx: Tx, itemId: string, qty: number, condition: string | null | undefined) {
  const { item, rows } = await load(tx, itemId);
  if (!usesConditionRows(item) || qty <= 0) return item.condition as Condition;
  const want = isCondition(condition) ? condition : (item.condition as Condition);

  if (want === item.condition) {
    const inOthers = rows.filter((r) => r.condition !== item.condition).reduce((s, r) => s + r.quantity, 0);
    const left     = item.quantity - inOthers;
    if (left < qty) throw new Error(`Only ${Math.max(0, left)} ${CONDITION_LABEL[want]} ${item.name} left.`);
    return want;
  }
  const row = rows.find((r) => r.condition === want);
  if (!row || row.quantity < qty) throw new Error(`Only ${row?.quantity ?? 0} ${CONDITION_LABEL[want]} ${item.name} left.`);
  if (row.quantity === qty) await tx.itemConditionStock.delete({ where: { id: row.id } });
  else await tx.itemConditionStock.update({ where: { id: row.id }, data: { quantity: { decrement: qty } } });
  return want;
}

// Stock coming in (return, restock) in a condition. Raise the item's quantity separately.
export async function addToCondition(tx: Tx, itemId: string, qty: number, condition: string | null | undefined) {
  if (qty <= 0) return;
  const { item } = await load(tx, itemId);
  if (!usesConditionRows(item)) return;
  const c = isCondition(condition) ? condition : (item.condition as Condition);
  if (c === item.condition) return;   // the rest of the quantity is already the main condition
  await tx.itemConditionStock.upsert({
    where:  { inventoryItemId_condition: { inventoryItemId: itemId, condition: c } },
    create: { inventoryItemId: itemId, condition: c, quantity: qty },
    update: { quantity: { increment: qty } },
  });
}

// Replace the split (Edit item, upload). `counts` is the full split by condition, `main` the main condition;
// the main condition's count is whatever the quantity leaves.
export async function setConditions(tx: Tx, itemId: string, counts: Partial<Record<Condition, number>>, main: Condition) {
  await tx.itemConditionStock.deleteMany({ where: { inventoryItemId: itemId } });
  const data = CONDITION_ORDER
    .filter((c) => c !== main && Math.floor(Number(counts[c] ?? 0)) > 0)
    .map((c) => ({ inventoryItemId: itemId, condition: c, quantity: Math.floor(Number(counts[c])) }));
  if (data.length) await tx.itemConditionStock.createMany({ data });
}

// The split must never hold more than the quantity (e.g. after units were deleted): trim Faulty first,
// then Used, Unused, New.
export async function reconcileConditions(tx: Tx, itemId: string) {
  const { item, rows } = await load(tx, itemId);
  let over = rows.reduce((s, r) => s + r.quantity, 0) - Math.max(0, item.quantity);
  if (over <= 0) return;
  for (const c of [...CONDITION_ORDER].reverse()) {
    const r = rows.find((x) => x.condition === c);
    if (!r || over <= 0) continue;
    const cut = Math.min(r.quantity, over);
    over -= cut;
    if (cut === r.quantity) await tx.itemConditionStock.delete({ where: { id: r.id } });
    else await tx.itemConditionStock.update({ where: { id: r.id }, data: { quantity: { decrement: cut } } });
  }
}

// Faulty stock doesn't count as usable.
export async function faultyCount(tx: Tx, itemId: string): Promise<number> {
  const { item, rows } = await load(tx, itemId);
  if (item.uncountable) return 0;
  if (isTrackedItem(item)) {
    return tx.assetInstance.count({ where: { inventoryItemId: itemId, status: "AVAILABLE", condition: "FAULTY" } });
  }
  if (item.condition === "FAULTY") return item.quantity - rows.reduce((s, r) => s + r.quantity, 0);
  return rows.find((r) => r.condition === "FAULTY")?.quantity ?? 0;
}

// Low / out of stock from usable stock (everything except Faulty). Checked-out / inactive stay as set.
export async function refreshStatus(tx: Tx, itemId: string) {
  const item = await tx.inventoryItem.findUnique({ where: { id: itemId }, select: { quantity: true, reorderLevel: true, status: true, uncountable: true } });
  if (!item) return;
  const usable = item.quantity - (await faultyCount(tx, itemId));
  const status = getAutoInventoryStatus({ quantity: usable, reorderLevel: item.reorderLevel, preferredStatus: item.status, uncountable: item.uncountable });
  if (status !== item.status) await tx.inventoryItem.update({ where: { id: itemId }, data: { status } });
}
