import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { cleanRoom, sameRoom, type RoomTake } from "@/lib/rooms";

// Database side of rooms (see src/lib/rooms.ts). Only items counted by quantity keep ItemLocationStock rows;
// rows never add up to more than the item's quantity, and the rest has no location.

type Tx = Prisma.TransactionClient;

// "Take from" choice when issuing: anywhere (no-location stock first, then the fullest room).
export const AUTO_ROOM = "*";

async function roomsOf(tx: Tx, itemId: string) {
  return tx.itemLocationStock.findMany({
    where:   { inventoryItemId: itemId },
    orderBy: [{ quantity: "desc" }, { location: "asc" }],
    select:  { id: true, location: true, quantity: true },
  });
}

async function lower(tx: Tx, room: { id: string; quantity: number }, n: number) {
  if (room.quantity - n <= 0) await tx.itemLocationStock.delete({ where: { id: room.id } });
  else await tx.itemLocationStock.update({ where: { id: room.id }, data: { quantity: { decrement: n } } });
}

// Take stock out of rooms. Call BEFORE the item's quantity is lowered.
// pick: AUTO_ROOM, "" (stock with no location) or a room name.
export async function takeFromRooms(tx: Tx, itemId: string, qty: number, pick: string = AUTO_ROOM): Promise<RoomTake[]> {
  if (!(qty > 0)) return [];
  const item = await tx.inventoryItem.findUnique({ where: { id: itemId }, select: { quantity: true, name: true } });
  if (!item) return [];
  const rooms = await roomsOf(tx, itemId);
  const none  = Math.max(0, item.quantity - rooms.reduce((s, r) => s + r.quantity, 0));

  if (pick === AUTO_ROOM) {
    const takes: RoomTake[] = [];
    let left = qty;
    const fromNone = Math.min(left, none);
    if (fromNone > 0) { takes.push({ location: null, quantity: fromNone }); left -= fromNone; }
    for (const r of rooms) {
      if (left <= 0) break;
      const n = Math.min(left, r.quantity);
      if (n <= 0) continue;
      await lower(tx, r, n);
      takes.push({ location: r.location, quantity: n });
      left -= n;
    }
    return takes;
  }

  const name = cleanRoom(pick);
  if (!name) {
    if (qty > none) throw new Error(`Only ${none} ${item.name} have no location set. Choose the location you are taking them from.`);
    return [{ location: null, quantity: qty }];
  }
  const room = rooms.find((r) => sameRoom(r.location, name));
  if (!room || room.quantity < qty) throw new Error(`Only ${room?.quantity ?? 0} ${item.name} left in ${name}.`);
  await lower(tx, room, qty);
  return [{ location: room.location, quantity: qty }];
}

// Put stock into a room (blank = no location: nothing to record). Returns the room name used.
export async function addToRoom(tx: Tx, itemId: string, qty: number, room: string | null | undefined): Promise<string | null> {
  const name = cleanRoom(room);
  if (!name || !(qty > 0)) return null;
  const existing = (await roomsOf(tx, itemId)).find((r) => sameRoom(r.location, name));
  if (existing) {
    await tx.itemLocationStock.update({ where: { id: existing.id }, data: { quantity: { increment: qty } } });
    return existing.location;
  }
  await tx.itemLocationStock.create({ data: { inventoryItemId: itemId, location: name, quantity: qty } });
  return name;
}

// Put back what an issue took (waybill line removed).
export async function restoreTakes(tx: Tx, itemId: string, takes: RoomTake[], scale = 1) {
  for (const t of takes) if (t.location) await addToRoom(tx, itemId, Math.round(t.quantity * scale), t.location);
}

// Replace an item's rooms (Edit Item). Same names are merged; empty rooms are dropped.
export async function setRooms(tx: Tx, itemId: string, rooms: { location: string; quantity: number }[]) {
  const merged = new Map<string, { location: string; quantity: number }>();
  for (const r of rooms) {
    const name = cleanRoom(r.location);
    const q    = Math.floor(Number(r.quantity));
    if (!name || !(q > 0)) continue;
    const cur = merged.get(name.toLowerCase()) ?? { location: name, quantity: 0 };
    cur.quantity += q;
    merged.set(name.toLowerCase(), cur);
  }
  await tx.itemLocationStock.deleteMany({ where: { inventoryItemId: itemId } });
  if (merged.size) {
    await tx.itemLocationStock.createMany({ data: [...merged.values()].map((r) => ({ inventoryItemId: itemId, ...r })) });
  }
}

// After stock went down some other way: rooms may not add up to more than the item's quantity.
export async function reconcileRooms(tx: Tx | typeof prisma, itemId: string) {
  const item = await tx.inventoryItem.findUnique({ where: { id: itemId }, select: { quantity: true } });
  if (!item) return;
  const rooms = await roomsOf(tx as Tx, itemId);
  let over = rooms.reduce((s, r) => s + r.quantity, 0) - Math.max(0, item.quantity);
  for (const r of rooms) {
    if (over <= 0) break;
    const n = Math.min(over, r.quantity);
    await lower(tx as Tx, r, n);
    over -= n;
  }
}

// Room names already used in a warehouse (for suggestions), A–Z.
export async function warehouseRooms(siteId: string): Promise<string[]> {
  const [rooms, units, labels] = await Promise.all([
    prisma.itemLocationStock.findMany({
      where: { inventoryItem: { inventorySiteId: siteId, isDeleted: false } }, distinct: ["location"], select: { location: true },
    }),
    prisma.assetInstance.findMany({
      where: { location: { not: null }, inventoryItem: { inventorySiteId: siteId, isDeleted: false } }, distinct: ["location"], select: { location: true },
    }),
    prisma.inventoryItem.findMany({
      where: { inventorySiteId: siteId, isDeleted: false, location: { not: null } }, distinct: ["location"], select: { location: true },
    }),
  ]);
  const seen = new Map<string, string>();
  for (const r of [...rooms, ...units, ...labels]) {
    const name = cleanRoom(r.location);
    if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}
