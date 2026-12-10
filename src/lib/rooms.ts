// Rooms (locations) inside a warehouse — shared by the server and the browser (no database code here).
//
// How stock is split across rooms:
//   • items counted by quantity: ItemLocationStock rows; whatever the rows don't cover has no location
//   • items tracked unit by unit: each unit's own location (AssetInstance.location)
//   • N/A (uncountable) items: just the item's location label

export const MAX_ROOM_LEN = 120;

// "  room   2 " -> "room 2". Empty string means no location.
export function cleanRoom(v: unknown): string {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_ROOM_LEN);
}

export const sameRoom = (a: string | null | undefined, b: string | null | undefined) =>
  cleanRoom(a).toLowerCase() === cleanRoom(b).toLowerCase();

// Units tracked one by one: from the item type's setting (older items without a type: Equipment / Cooling).
export function isTrackedItem(item: { itemType: string; typeRef?: { tracked: boolean } | null }): boolean {
  return item.typeRef?.tracked ?? (item.itemType === "EQUIPMENT" || item.itemType === "COOLING_INFRASTRUCTURE");
}

export type RoomPart = { location: string | null; quantity: number | null };   // location null = no location

export type RoomSource = {
  quantity:    number;
  uncountable: boolean;
  tracked:     boolean;
  location:    string | null;                                   // item label
  rooms?:      { location: string; quantity: number }[];        // quantity items
  units?:      { location: string | null; status: string }[];   // tracked items (all units)
};

// Where an item's stock is, largest room first; "no location" last.
export function roomBreakdown(item: RoomSource): RoomPart[] {
  if (item.uncountable) {
    const label = cleanRoom(item.location);
    return label ? [{ location: label, quantity: null }] : [];
  }

  const counts = new Map<string, { location: string; quantity: number }>();
  const add = (loc: string | null | undefined, n: number) => {
    const name = cleanRoom(loc);
    if (!name || n <= 0) return 0;
    const key  = name.toLowerCase();
    const cur  = counts.get(key) ?? { location: name, quantity: 0 };
    cur.quantity += n;
    counts.set(key, cur);
    return n;
  };

  let placed = 0;
  if (item.tracked) {
    // Units with no room of their own, and stock with no units yet (e.g. uploaded without
    // "Create Entities"), sit in the item's own location.
    const label = cleanRoom(item.location);
    for (const u of item.units ?? []) if (u.status === "AVAILABLE") placed += add(u.location || label, 1);
    if (label) placed += add(label, item.quantity - placed);
  } else {
    for (const r of item.rooms ?? []) placed += add(r.location, r.quantity);
  }

  const parts: RoomPart[] = [...counts.values()].sort((a, b) => b.quantity - a.quantity || a.location.localeCompare(b.location));
  const none = Math.max(0, item.quantity - placed);
  if (parts.length && none > 0) parts.push({ location: null, quantity: none });
  return parts;
}

// "Room 2" (everything in one room) · "Room 2 (3) · Room 3 (2) · No location (1)" · "" (nowhere set)
export function roomText(parts: RoomPart[]): string {
  if (!parts.length) return "";
  if (parts.length === 1) return parts[0].location ?? "";
  return parts.map((p) => `${p.location ?? "No location"}${p.quantity != null ? ` (${p.quantity})` : ""}`).join(" · ");
}

// Rooms an issue took its stock from, as saved on WarehouseIssue.fromLocations.
export type RoomTake = { location: string | null; quantity: number };

export function parseTakes(v: unknown): RoomTake[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((t) => {
    const q = Math.floor(Number((t as RoomTake)?.quantity));
    if (!Number.isFinite(q) || q <= 0) return [];
    return [{ location: cleanRoom((t as RoomTake)?.location) || null, quantity: q }];
  });
}

// For waybills: "Room 2" or "Room 2 (3), Room 3 (2)". Empty when nothing was in a room.
export function takesText(takes: RoomTake[]): string {
  const named = takes.filter((t) => t.location);
  if (!named.length) return "";
  if (takes.length === 1) return named[0].location!;
  return takes.map((t) => `${t.location ?? "No location"} (${t.quantity})`).join(", ");
}
