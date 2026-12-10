import { notifyStockLevels } from "@/lib/notifications";
import { cleanRoom, isTrackedItem, roomBreakdown, roomText } from "@/lib/rooms";
import { setRooms, warehouseRooms } from "@/lib/rooms-db";
import { canEditStore, storeEditor } from "@/lib/access";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile, getEditorProfile, isAdminProfile } from "@/lib/auth";
import { getAutoInventoryStatus } from "@/lib/inventory-status";
import { logActivity } from "@/lib/activity";
import { getWarehouseTypeOptions, resolveItemTypeForSave, legacyKeyFor } from "@/lib/item-type-registry";
import type { EquipmentCondition, InventoryItemStatus } from "@prisma/client";
import EditInventoryItemClient from "./EditInventoryItemClient";
import { CONDITION_ORDER, conditionBreakdown, conditionText, isCondition, type Condition } from "@/lib/conditions";
import { refreshStatus, setConditions } from "@/lib/conditions-db";

const VALID_CONDITIONS = ["NEW", "UNUSED", "USED", "FAULTY"];

export default async function EditInventoryItemPage({
  params,
}: {
  params: Promise<{ siteId: string; itemId: string }>;
}) {
  const { siteId, itemId } = await params;

  const profile = await getCurrentProfile();
  const role    = profile?.role ?? "VIEWER";
  const canEdit = canEditStore(profile, siteId); // editor role + full access here

  if (!canEdit) redirect(`/store/sites/${siteId}`);

  const site = await prisma.inventorySite.findUnique({
    where:  { id: siteId },
    select: { id: true, name: true, location: true },
  });
  if (!site) return notFound();

  const siteName = site.name;

  const item = await prisma.inventoryItem.findFirst({
    where:  { id: itemId, inventorySiteId: siteId },
    select: {
      id:               true,
      itemType:         true,
      typeId:           true,
      subTypeId:        true,
      name:             true,
      description:      true,
      itemCode:         true,
      manufacturer:     true,
      model:            true,
      location:         true,
      quantity:         true,
      uncountable:      true,
      unit:             true,
      reorderLevel:     true,
      targetStockLevel: true,
      status:           true,
      condition:        true,
      _count:           { select: { instances: true } },
      typeRef:          { select: { tracked: true } },
      rooms:            { select: { location: true, quantity: true }, orderBy: { quantity: "desc" } },
      instances:        { select: { location: true, status: true, condition: true } },
      conditionStock:   { select: { condition: true, quantity: true } },
    },
  });
  if (!item) return notFound();

  const { _count, typeRef, rooms, instances, conditionStock, ...rest } = item;
  const safeItem      = rest;
  const instanceCount = _count.instances;
  const itemTracked   = isTrackedItem({ itemType: item.itemType, typeRef });
  const unitRoomsText = itemTracked ? roomText(roomBreakdown({ ...rest, tracked: true, units: instances })) : "";
  const roomOptions   = await warehouseRooms(siteId);
  // Stock per condition: quantity items edit the split here; tracked units each carry their own.
  const condParts     = conditionBreakdown({ ...rest, tracked: itemTracked, conditionStock, units: instances });
  const unitCondText  = itemTracked ? conditionText(condParts) : "";

  // Types for this warehouse; the item's current type/sub-type always stays selectable (even if switched off here).
  const canManageTypes = isAdminProfile(profile);
  const allOptions     = await getWarehouseTypeOptions(siteId, true);
  const typeOptions    = canManageTypes ? allOptions : allOptions
    .filter((o) => o.enabledHere || o.id === item.typeId)
    .map((o) => ({ ...o, otherSubTypes: o.otherSubTypes.filter((s) => s.id === item.subTypeId) }));

  async function updateInventoryItem(formData: FormData) {
    "use server";

    // Re-check the caller on submit (role or suspension may have changed since the page loaded).
    const actor = await storeEditor(siteId);
    if (!actor) redirect(`/store/sites/${siteId}`);

    const typeIdRaw        = String(formData.get("typeId")           ?? "").trim();
    const subTypeIdRaw     = String(formData.get("subTypeId")        ?? "").trim();
    const name             = String(formData.get("name")             ?? "").trim();
    const description      = String(formData.get("description")      ?? "").trim();
    const itemCode         = String(formData.get("itemCode")         ?? "").trim();
    const manufacturer     = String(formData.get("manufacturer")     ?? "").trim();
    const model            = String(formData.get("model")            ?? "").trim();
    const location         = cleanRoom(formData.get("location"));
    let   roomRows: { location: string; quantity: number }[] = [];
    try {
      const raw = JSON.parse(String(formData.get("roomsJson") ?? "[]"));
      if (Array.isArray(raw)) roomRows = raw.map((r) => ({ location: cleanRoom(r?.location), quantity: Math.floor(Number(r?.quantity)) }))
        .filter((r) => r.location && r.quantity > 0);
    } catch {}
    const quantityRaw      = String(formData.get("quantity")         ?? "").trim();
    const unit             = String(formData.get("unit")             ?? "").trim();
    const reorderRaw       = String(formData.get("reorderLevel")     ?? "").trim();
    const targetStockRaw   = String(formData.get("targetStockLevel") ?? "").trim();
    const statusRaw        = String(formData.get("status")           ?? "AVAILABLE").trim();
    const conditionRaw     = String(formData.get("condition")        ?? "NEW").trim();
    // Split by condition (items counted by quantity): counts for the conditions other than the main one.
    const otherCounts: Partial<Record<Condition, number>> = {};
    try {
      const raw = JSON.parse(String(formData.get("conditionsJson") ?? "{}"));
      for (const c of CONDITION_ORDER) {
        const n = Math.floor(Number(raw?.[c]));
        if (Number.isFinite(n) && n > 0) otherCounts[c] = n;
      }
    } catch {}
    const uncountable      = formData.get("uncountable") === "on";
    const generateEntities = formData.get("generateEntities") === "on";

    const condition = (VALID_CONDITIONS.includes(conditionRaw) ? conditionRaw : "NEW") as EquipmentCondition;

    const fail = (msg: string) =>
      redirect(`/store/sites/${siteId}/items/${itemId}/edit?error=${encodeURIComponent(msg)}`);

    if (!name) fail("Item name is required");

    // Keeping the current type/sub-type is always allowed; changing to one not used here needs an admin.
    const keepsType = typeIdRaw === safeItem.typeId && (subTypeIdRaw || null) === safeItem.subTypeId;
    let typeData: { itemType: ReturnType<typeof legacyKeyFor>; typeId: string; subTypeId: string | null } | null = null;
    if (!keepsType) {
      const resolved = await resolveItemTypeForSave(siteId, typeIdRaw, subTypeIdRaw || null, isAdminProfile(actor));
      if (!resolved.ok) return fail(resolved.message);
      typeData = { itemType: legacyKeyFor(resolved.type), typeId: resolved.type.id, subTypeId: resolved.subTypeId };
    }

    const quantity    = uncountable ? 0 : (quantityRaw   === "" ? 0    : Number(quantityRaw));

    // Rooms: kept per room for items counted by quantity (type as saved now); units carry their own room.
    const finalTypeId = typeData?.typeId ?? safeItem.typeId;
    const finalType   = finalTypeId ? await prisma.itemType.findUnique({ where: { id: finalTypeId }, select: { tracked: true } }) : null;
    const roomsKept   = !uncountable && !isTrackedItem({ itemType: typeData?.itemType ?? safeItem.itemType, typeRef: finalType });
    const roomsTotal  = roomRows.reduce((sum, r) => sum + r.quantity, 0);
    if (roomsKept && roomsTotal > Math.trunc(quantity)) fail(`The locations add up to ${roomsTotal}, more than the quantity (${Math.trunc(quantity)}).`);
    // The item's location label: N/A items type it; otherwise it follows the main room (default for restocks).
    const label = uncountable ? location : roomsKept ? ([...roomRows].sort((a, b) => b.quantity - a.quantity)[0]?.location ?? safeItem.location) : safeItem.location;
    delete otherCounts[condition];
    const othersTotal = Object.values(otherCounts).reduce((s, n) => s + (n ?? 0), 0);
    if (roomsKept && othersTotal > Math.trunc(quantity)) fail(`The conditions add up to more than the quantity (${Math.trunc(quantity)}).`);
    const reorder     = uncountable ? 0 : (reorderRaw    === "" ? 0    : Number(reorderRaw));
    const targetStock = uncountable ? null : (targetStockRaw === "" ? null : Number(targetStockRaw));

    const validStatuses   = ["AVAILABLE", "LOW_STOCK", "OUT_OF_STOCK", "CHECKED_OUT", "INACTIVE"];
    const preferredStatus = validStatuses.includes(statusRaw) ? (statusRaw as InventoryItemStatus) : null;

    const finalStatus = getAutoInventoryStatus({
      quantity:        Math.trunc(quantity),
      reorderLevel:    Math.trunc(reorder),
      preferredStatus,
      uncountable,
    });

    if (itemCode && itemCode !== safeItem.itemCode) {
      const existing = await prisma.inventoryItem.findFirst({
        where:  { itemCode, NOT: { id: itemId } },
        select: { id: true },
      });
      if (existing) fail(`Item code ${itemCode} is already in use`);
    }

    if (generateEntities && !uncountable && !itemCode) {
      fail("An item code is needed before entity codes can be generated");
    }

    let createdEntities   = 0;
    let conditionChanged  = false;

    try {
      // Stock before the change, so a drop into low / out of stock raises an alert (like issuing does).
      const before  = await prisma.inventoryItem.findUnique({ where: { id: itemId }, select: { quantity: true } });
      const updated = await prisma.$transaction(async (tx) => {
        const before = await tx.inventoryItem.findUnique({
          where:  { id: itemId },
          select: { condition: true },
        });
        conditionChanged = before?.condition !== condition;

        const saved = await tx.inventoryItem.update({
          where: { id: itemId },
          data: {
            ...(typeData ?? {}),
            name,
            description:      description  || null,
            itemCode:         itemCode     || null,
            manufacturer:     manufacturer || null,
            model:            model        || null,
            location:         label        || null,
            quantity:         Math.trunc(quantity),
            uncountable,
            unit:             unit         || null,
            reorderLevel:     Math.trunc(reorder),
            targetStockLevel: targetStock === null ? null : Math.trunc(targetStock),
            status:           finalStatus,
            condition,
          },
        });

        await setRooms(tx, itemId, roomsKept ? roomRows : []);
        // Same rule as rooms: quantity items keep a split by condition; tracked units carry their own.
        await setConditions(tx, itemId, roomsKept ? otherCounts : {}, condition);

        // Units follow a changed condition only while they are all in the old one (never undo a split
        // made unit by unit — that is set on the units page).
        if (conditionChanged && before) {
          const split = await tx.assetInstance.count({ where: { inventoryItemId: itemId, condition: { not: before.condition } } });
          if (!split) {
            await tx.assetInstance.updateMany({
              where: { inventoryItemId: itemId },
              data:  { condition },
            });
          }
        }

        if (generateEntities && !uncountable && itemCode) {
          const existingUnits = await tx.assetInstance.findMany({
            where:  { inventoryItemId: itemId },
            select: { entityCode: true },
          });

          const missing = Math.trunc(quantity) - existingUnits.length;

          if (missing > 0) {
            let maxSuffix = 0;
            for (const { entityCode } of existingUnits) {
              if (!entityCode?.startsWith(`${itemCode}-`)) continue;
              const n = parseInt(entityCode.slice(itemCode.length + 1), 10);
              if (!isNaN(n) && n > maxSuffix) maxSuffix = n;
            }

            const codes = Array.from({ length: missing }, (_, i) =>
              `${itemCode}-${String(maxSuffix + i + 1).padStart(2, "0")}`
            );

            const clash = await tx.assetInstance.findFirst({
              where:  { entityCode: { in: codes } },
              select: { entityCode: true },
            });
            if (clash) throw new Error(`Entity code ${clash.entityCode} already exists`);

            await tx.assetInstance.createMany({
              data: codes.map((entityCode) => ({
                inventoryItemId: itemId,
                entityCode,
                condition,
                status: "AVAILABLE" as const,
              })),
            });
            createdEntities = missing;
          }
        }

        await refreshStatus(tx, itemId);   // low / out of stock from usable (non-faulty) stock
        return saved;
      }, { timeout: 30000 });

      await logActivity({
        type:       "INVENTORY_ITEM_UPDATED",
        title:      `Updated: ${updated.name}`,
        details:    `Site: ${siteName}. Code: ${updated.itemCode ?? "—"}.${updated.location ? ` Location: ${updated.location}.` : ""} ${uncountable ? "Qty: N/A." : `Qty: ${updated.quantity}.`} Status: ${updated.status}. Condition: ${condition}${conditionChanged ? " (changed)" : ""}.${createdEntities ? ` ${createdEntities} entity code${createdEntities === 1 ? "" : "s"} generated.` : ""}`,
        actorEmail: profile?.email ?? null,
        entityType: "INVENTORY_ITEM",
        entityId:   updated.id,
      });

      const dropped = (before?.quantity ?? 0) - updated.quantity;
      if (!uncountable && dropped > 0) {
        await notifyStockLevels([{ itemId: updated.id, taken: dropped }], siteName, siteId, profile?.email ?? null);
      }
    } catch (e) {
      console.error(e);
      const msg = (e as Error)?.message?.startsWith("Entity code") ? (e as Error).message : "Could not update inventory item";
      fail(msg);
    }

    redirect(`/store/sites/${siteId}`);
  }

  return (
    <EditInventoryItemClient
      site={site}
      item={safeItem}
      instanceCount={instanceCount}
      action={updateInventoryItem}
      typeOptions={typeOptions}
      canManageTypes={canManageTypes}
      rooms={rooms}
      unitRoomsText={unitRoomsText}
      roomOptions={roomOptions}
      tracked={itemTracked}
      conditionParts={condParts.filter((p) => p.quantity !== null).map((p) => ({ condition: p.condition, quantity: p.quantity ?? 0 }))}
      unitConditionsText={unitCondText}
    />
  );
}
