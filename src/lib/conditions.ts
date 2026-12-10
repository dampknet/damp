// Conditions of an item's stock — shared by the server and the browser (no database code here).
//
// One item holds stock in several conditions:
//   • items counted by quantity: ItemConditionStock rows for conditions other than the item's main
//     condition (InventoryItem.condition); the rest of the quantity is in the main condition
//   • items tracked unit by unit: each available unit's own condition (stock with no units yet is in
//     the main condition)
//   • N/A (uncountable) items: just the main condition
// Faulty stock is shown but doesn't count as usable (alerts, low stock).

export type Condition = "NEW" | "UNUSED" | "USED" | "FAULTY";
export const CONDITION_ORDER: Condition[] = ["NEW", "UNUSED", "USED", "FAULTY"];
export const CONDITION_LABEL: Record<Condition, string> = { NEW: "New", UNUSED: "Unused", USED: "Used", FAULTY: "Faulty" };

export const isCondition = (c: unknown): c is Condition => typeof c === "string" && (CONDITION_ORDER as string[]).includes(c);

export type ConditionPart = { condition: Condition; quantity: number | null };

export type ConditionSource = {
  quantity:        number;
  uncountable:     boolean;
  tracked:         boolean;
  condition:       string;                                          // main condition
  conditionStock?: { condition: string; quantity: number }[];       // quantity items
  units?:          { condition: string; status: string }[];         // tracked items (all units)
};

// Stock per condition, New → Faulty. Conditions with nothing are left out.
export function conditionBreakdown(item: ConditionSource): ConditionPart[] {
  const main = isCondition(item.condition) ? item.condition : "NEW";
  if (item.uncountable) return [{ condition: main, quantity: null }];

  const counts = new Map<Condition, number>();
  const add = (c: string, n: number) => {
    if (n <= 0) return 0;
    const k = isCondition(c) ? c : main;
    counts.set(k, (counts.get(k) ?? 0) + n);
    return n;
  };

  let placed = 0;
  if (item.tracked) {
    for (const u of item.units ?? []) if (u.status === "AVAILABLE") placed += add(u.condition, 1);
  } else {
    for (const r of item.conditionStock ?? []) if (r.condition !== main) placed += add(r.condition, r.quantity);
  }
  add(main, item.quantity - placed);

  return CONDITION_ORDER.filter((c) => counts.has(c)).map((c) => ({ condition: c, quantity: counts.get(c)! }));
}

export const faultyQty = (parts: ConditionPart[]) => parts.find((p) => p.condition === "FAULTY")?.quantity ?? 0;

// "New 300 · Used 20 · Faulty 2" — or just "New" when everything is in one condition.
export function conditionText(parts: ConditionPart[]): string {
  if (parts.length <= 1) return parts[0] ? CONDITION_LABEL[parts[0].condition] : "";
  return parts.map((p) => `${CONDITION_LABEL[p.condition]} ${p.quantity ?? ""}`.trim()).join(" · ");
}
