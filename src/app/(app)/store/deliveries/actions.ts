"use server";

import { revalidatePath }    from "next/cache";
import { prisma }            from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import { logActivity }       from "@/lib/activity";
import { notify }            from "@/lib/notifications";
import type { EquipmentCondition } from "@prisma/client";
import {
  loadIssueForReturn, receiveReturnsBatch, recordReturnsBatchEffects, returnableLines, isTracked, defaultReturnCondition,
  outstandingQty, CONDITIONS, KEPT_AT_SITE, type ReceiveInput, type ReturnDone,
} from "@/lib/returns";

export type ConfirmItem = {
  id:           string;
  used?:        number;     // bulk items: how many were used at the destination
  usedLineIds?: string[];   // tracked items: which units were installed
};

// Items taken out of the confirm window because they are coming back instead of being delivered.
export type ConfirmReturn = { id: string; condition?: string };

// Master admins confirm what was delivered and how much was actually used.
// Whatever wasn't used is "awaiting return" — or goes straight back into stock if it came back already.
// Items marked "Return" go straight back into stock instead. One Delivered + one Returned alert per place.
export async function confirmDeliveries(
  items: ConfirmItem[],
  note: string,
  backNow = false,
  returnedBy = "",
  returns: ConfirmReturn[] = [],
): Promise<{ ok: boolean; message: string }> {
  const me = await getCurrentProfile();
  if (!me?.isMasterAdmin) return { ok: false, message: "Only a master admin can confirm deliveries." };

  const back = (Array.isArray(returns) ? returns : []).filter((x) => x && typeof x.id === "string").slice(0, 500);
  const backIds = new Set(back.map((b) => b.id));
  const list = (Array.isArray(items) ? items : []).filter((x) => x && typeof x.id === "string" && !backIds.has(x.id)).slice(0, 500);
  if (!list.length && !back.length) return { ok: false, message: "Select at least one item." };
  const cleanNote = String(note ?? "").trim().slice(0, 500) || null;

  // Load and validate everything first, so nothing is half-saved.
  type Plan = { issue: NonNullable<Awaited<ReturnType<typeof loadIssueForReturn>>>; used: number; usedLineIds: string[] };
  const plans: Plan[] = [];
  for (const it of list) {
    const issue = await loadIssueForReturn(it.id);
    if (!issue || issue.deliveryStatus !== "PENDING") continue;
    const stillOut = issue.quantityTaken - issue.quantityReturned;

    if (isTracked(issue)) {
      const open = new Set(returnableLines(issue).map((l) => l.id));
      const ids  = [...new Set(it.usedLineIds ?? returnableLines(issue).map((l) => l.id))];
      if (ids.some((id) => !open.has(id))) return { ok: false, message: `"${issue.inventoryItem.name}": one of the selected units is no longer out.` };
      plans.push({ issue, used: ids.length, usedLineIds: ids });
    } else {
      const used = it.used === undefined ? stillOut : Math.floor(Number(it.used));
      if (!Number.isFinite(used) || used < 0 || used > stillOut) {
        return { ok: false, message: `"${issue.inventoryItem.name}": used must be between 0 and ${stillOut}.` };
      }
      plans.push({ issue, used, usedLineIds: [] });
    }
  }

  // Items coming back instead of being delivered: everything still out goes back into stock.
  const backBy = returnedBy.trim();
  const returnInputs: ReceiveInput[] = [];
  for (const b of back) {
    const issue = await loadIssueForReturn(b.id);
    if (!issue || issue.deliveryStatus !== "PENDING" || outstandingQty(issue) < 1) continue;
    const def  = defaultReturnCondition(issue);
    const cond = (CONDITIONS as string[]).includes(String(b.condition)) ? (b.condition as EquipmentCondition) : def;
    returnInputs.push(isTracked(issue)
      ? { issueId: issue.id, returnedBy: backBy || issue.takenBy, note: cleanNote,
          units: returnableLines(issue).map((l) => ({ lineId: l.id, condition: cond === def ? l.assetInstance.condition : cond })) }
      : { issueId: issue.id, returnedBy: backBy || issue.takenBy, note: cleanNote, quantity: outstandingQty(issue), condition: cond });
  }
  if (!plans.length && !returnInputs.length) return { ok: false, message: "Those items are already confirmed (or were removed)." };

  const now = new Date();
  let confirmed = 0;
  for (const p of plans) {
    // A returnable item used up completely at the destination is closed: nothing will come back.
    const keptAtSite = p.issue.status === "OPEN" && p.used + p.issue.quantityReturned >= p.issue.quantityTaken;
    // Only rows that are still PENDING change, so two people confirming at once can't double-count.
    const { count } = await prisma.warehouseIssue.updateMany({
      where: { id: p.issue.id, deliveryStatus: "PENDING" },
      data:  {
        deliveryStatus: "DELIVERED", deliveredAt: now, deliveredBy: me.email, deliveryNote: cleanNote, quantityUsed: p.used,
        ...(keptAtSite ? { status: "RETURNED", returnedAt: now, returnedBy: p.issue.quantityReturned > 0 ? "Used at site + returned" : KEPT_AT_SITE } : {}),
      },
    });
    if (!count) continue;
    confirmed++;
    if (p.usedLineIds.length) {
      await prisma.warehouseIssueLine.updateMany({ where: { id: { in: p.usedLineIds } }, data: { usedAt: now } });
    }
  }

  // Leftovers brought back with the engineer: straight back into stock (same condition as issued).
  if (backNow) {
    for (const p of plans) {
      const fresh = await loadIssueForReturn(p.issue.id);
      if (!fresh || fresh.deliveryStatus !== "DELIVERED") continue;
      const input: ReceiveInput = isTracked(fresh)
        ? { issueId: fresh.id, returnedBy: backBy || fresh.takenBy, note: cleanNote, units: returnableLines(fresh).map((l) => ({ lineId: l.id, condition: l.assetInstance.condition })) }
        : { issueId: fresh.id, returnedBy: backBy || fresh.takenBy, note: cleanNote, quantity: fresh.quantityTaken - (fresh.quantityUsed ?? 0) - fresh.quantityReturned, condition: defaultReturnCondition(fresh) };
      if ((input.units?.length ?? input.quantity ?? 0) < 1) continue;
      returnInputs.push(input);
    }
  }

  let backUnits = 0;
  let backFailures: string[] = [];
  let returnedNow: ReturnDone[] = [];
  if (returnInputs.length) {
    const r = await receiveReturnsBatch(returnInputs, me.email);
    returnedNow  = r.done;
    backFailures = r.failed;
    backUnits    = r.done.reduce((s, x) => s + x.units, 0);
    const by = backBy || [...new Set(returnInputs.map((i) => i.returnedBy))].join(", ");
    if (r.done.length) await recordReturnsBatchEffects(r.done, by, me.email);
  }
  const returnedInstead = returnedNow.filter((r) => backIds.has(r.issueId));
  const unitsInstead    = returnedInstead.reduce((s, r) => s + r.units, 0);
  const leftoversBack   = backUnits - unitsInstead;


  // One activity entry + one notification per destination.
  const byDest = new Map<string, Plan[]>();
  for (const p of plans) {
    const key = p.issue.destinationName ? p.issue.destinationName.trim().toLowerCase() : "—";
    byDest.set(key, [...(byDest.get(key) ?? []), p]);
  }
  for (const [, rows] of byDest) {
    const destName = rows[0].issue.destinationName ?? "destination";
    const siteId   = rows[0].issue.destinationSiteId;
    const summary  = rows.map((r) => `${r.issue.inventoryItem.name}: used ${r.used} of ${r.issue.quantityTaken - r.issue.quantityReturned}`).join("; ");

    await logActivity({
      type:       "INVENTORY_DELIVERY_CONFIRMED",
      title:      `Delivered at ${destName}: ${rows.length} item type(s)`,
      details:    `${summary}.${cleanNote ? ` Note: ${cleanNote}.` : ""} Confirmed by ${me.email}.`,
      actorEmail: me.email,
      entityType: siteId ? "SITE" : null,
      entityId:   siteId,
    });
    const leftovers = rows.some((r) => r.used < r.issue.quantityTaken - r.issue.quantityReturned);
    await notify({
      type:       "DELIVERY_CONFIRMED",
      title:      rows.length === 1
        ? `${rows[0].issue.inventoryItem.name} confirmed delivered at ${destName}`
        : `${rows.length} items confirmed delivered at ${destName}`,
      body:       `${summary}.${leftovers && !backNow ? " Unused items are awaiting return." : ""}${cleanNote ? ` Note: ${cleanNote}` : ""}`,
      link:       siteId ? `/sites/${siteId}/store` : `/store/deliveries?place=${encodeURIComponent(destName)}`,
      actorEmail: me.email,
      siteIds:    [...new Set(rows.map((r) => r.issue.inventorySiteId))], // emails go to people with these warehouses
      details: {
        items: rows.map((r) => ({
          name: r.issue.inventoryItem.name,
          qty:  `used ${r.used} of ${r.issue.quantityTaken - r.issue.quantityReturned}`,
        })),
        rows: [
          ["Delivered at", destName],
          ["From", [...new Set(rows.map((r) => r.issue.inventorySite.name))].join(", ")],
          ["Unused items", leftovers && !backNow ? "Awaiting return to the store" : null],
          ["Note", cleanNote],
        ],
        actorLabel: "Confirmed by",
      },
    });
  }

  revalidatePath("/store/deliveries");
  revalidatePath("/store/returns");
  revalidatePath("/store/checkouts");
  revalidatePath("/store/issues");
  for (const w of new Set([...plans.map((p) => p.issue.inventorySiteId), ...returnedNow.map((r) => r.warehouseId)])) {
    revalidatePath(`/store/sites/${w}/issues`);
    revalidatePath(`/store/sites/${w}`);
  }
  revalidatePath("/sites/[id]/store", "page");

  const awaiting = plans.reduce((s, p) => s + Math.max(0, p.issue.quantityTaken - p.issue.quantityReturned - p.used), 0) - leftoversBack;
  return {
    ok: backFailures.length === 0,
    message: (confirmed ? `${confirmed} item${confirmed === 1 ? "" : "s"} confirmed delivered.` : "")
      + (returnedInstead.length ? ` ${returnedInstead.length} item${returnedInstead.length === 1 ? "" : "s"} (${unitsInstead} unit${unitsInstead === 1 ? "" : "s"}) returned to stock instead.` : "")
      + (leftoversBack ? ` ${leftoversBack} unused unit${leftoversBack === 1 ? "" : "s"} put back in stock.` : "")
      + (awaiting > 0 ? ` ${awaiting} unused unit${awaiting === 1 ? " is" : "s are"} awaiting return.` : "")
      + (backFailures.length ? ` Could not put back: ${backFailures.join("; ")}` : ""),
  };
}
