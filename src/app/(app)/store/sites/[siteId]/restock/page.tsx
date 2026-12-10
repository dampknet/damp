import { canEditStore, storeEditor } from "@/lib/access";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile, getEditorProfile } from "@/lib/auth";
import { getAutoInventoryStatus } from "@/lib/inventory-status";
import { CONDITION_LABEL, conditionBreakdown, conditionText, isCondition } from "@/lib/conditions";
import { addToCondition, refreshStatus } from "@/lib/conditions-db";
import { logActivity } from "@/lib/activity";
import { generateItemCode } from "@/lib/inventory-upload";
import RestockInventoryItemClient from "./RestockInventoryItemClient";
import { TYPE_NAMES } from "@/lib/item-types";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { cleanRoom, isTrackedItem, roomBreakdown, roomText } from "@/lib/rooms";
import { addToRoom, warehouseRooms } from "@/lib/rooms-db";

export default async function RestockInventoryItemPage({
  params,
}: {
  params: Promise<{ siteId: string }>;
}) {
  const { siteId } = await params;

  const profile = await getCurrentProfile();
  const role    = profile?.role ?? "VIEWER";
  const canEdit = canEditStore(profile, siteId); // editor role + full access here

  if (!canEdit) redirect(`/store/sites/${siteId}`);

  const site = await prisma.inventorySite.findUnique({
    where:  { id: siteId },
    select: { id: true, name: true, location: true },
  });
  if (!site) return notFound();

  // ✅ Capture before server action closure
  const siteName = site.name;

  const rawItems = await prisma.inventoryItem.findMany({
    where:   { inventorySiteId: siteId, isDeleted: false, status: { not: "INACTIVE" } },
    orderBy: { name: "asc" },
    select: {
      id:               true,
      name:             true,
      itemType:         true,
      ...TYPE_NAMES,
      typeRef:          { select: { name: true, tracked: true } },
      itemCode:         true,
      quantity:         true,
      uncountable:      true,
      unit:             true,
      reorderLevel:     true,
      targetStockLevel: true,
      status:           true,
      location:         true,
      condition:        true,
      rooms:            { select: { location: true, quantity: true } },
      conditionStock:   { select: { condition: true, quantity: true } },
      instances: {
        select:  { entityCode: true, status: true, location: true, condition: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  const items = rawItems.map(({ instances, rooms, conditionStock, ...item }) => {
    const tracked = isTrackedItem({ itemType: item.itemType, typeRef: item.typeRef });
    const parts   = roomBreakdown({ ...item, tracked, rooms, units: instances });
    return {
      ...item,
      entityCodePreview: instances.slice(0, 3).map((i) => i.entityCode).join(", ") || "-",
      roomsText:   roomText(parts),
      conditionsText: conditionText(conditionBreakdown({ ...item, tracked, conditionStock, units: instances })),
      // New stock goes into the item's main room unless another is typed.
      defaultRoom: parts.find((x) => x.location)?.location ?? cleanRoom(item.location),
    };
  });
  const roomOptions = await warehouseRooms(siteId);

  async function restockItem(formData: FormData) {
    "use server";

    // Re-check the caller on submit (role or suspension may have changed since the page loaded).
    if (!(await storeEditor(siteId))) redirect(`/store/sites/${siteId}`);

    const inventoryItemId  = String(formData.get("inventoryItemId") ?? "").trim();
    const quantityAddedRaw = String(formData.get("quantityAdded")   ?? "").trim();
    const dateBoughtRaw    = String(formData.get("dateBought")      ?? "").trim();
    const dateReceivedRaw  = String(formData.get("dateReceived")    ?? "").trim();
    const supplier         = String(formData.get("supplier")        ?? "").trim();
    const receivedBy       = String(formData.get("receivedBy")      ?? "").trim();
    const note             = String(formData.get("note")            ?? "").trim();
    const room             = cleanRoom(formData.get("location"));
    const condRaw          = String(formData.get("condition") ?? "").trim();
    const condition        = isCondition(condRaw) ? condRaw : "NEW";

    if (!inventoryItemId) {
      redirect(`/store/sites/${siteId}/restock?error=${encodeURIComponent("Please select an item")}`);
    }

    const quantityAdded = Number(quantityAddedRaw);
    if (!Number.isFinite(quantityAdded) || quantityAdded <= 0) {
      redirect(`/store/sites/${siteId}/restock?error=${encodeURIComponent("Quantity must be greater than 0")}`);
    }

    if (!dateReceivedRaw) {
      redirect(`/store/sites/${siteId}/restock?error=${encodeURIComponent("Date received is required")}`);
    }

    const dateReceived = new Date(dateReceivedRaw);
    if (isNaN(dateReceived.getTime())) {
      redirect(`/store/sites/${siteId}/restock?error=${encodeURIComponent("Date received is invalid")}`);
    }

    let dateBought: Date | null = null;
    if (dateBoughtRaw) {
      dateBought = new Date(dateBoughtRaw);
      if (isNaN(dateBought.getTime())) {
        redirect(`/store/sites/${siteId}/restock?error=${encodeURIComponent("Date bought is invalid")}`);
      }
    }

    const item = await prisma.inventoryItem.findUnique({
      where:  { id: inventoryItemId },
      select: {
        id: true, name: true, unit: true, itemCode: true,
        inventorySiteId: true, quantity: true, uncountable: true, itemType: true, typeRef: { select: { tracked: true } },
        reorderLevel: true, targetStockLevel: true, status: true,
      },
    });

    if (!item || item.inventorySiteId !== siteId) {
      redirect(`/store/sites/${siteId}/restock?error=${encodeURIComponent("Selected item is invalid")}`);
    }

    const nextQty    = item.quantity + Math.trunc(quantityAdded);
    const nextStatus = getAutoInventoryStatus({
      quantity:        nextQty,
      reorderLevel:    item.reorderLevel,
      preferredStatus: item.status === "INACTIVE" ? "INACTIVE" : null,
    });

    // ✅ Capture primitives for closure
    const capturedItemId   = item.id;
    const capturedItemName = item.name;
    const capturedItemCode = item.itemCode;
    const capturedUnit     = item.unit;
    const capturedTracked  = isTrackedItem(item);
    const capturedCounted  = !item.uncountable;

    try {
      const result = await prisma.$transaction(async (tx) => {
        const restock = await tx.inventoryRestock.create({
          data: {
            inventoryItemId: capturedItemId,
            inventorySiteId: siteId,
            quantityAdded:   Math.trunc(quantityAdded),
            dateBought,
            dateReceived,
            supplier:        supplier   || null,
            receivedBy:      receivedBy || null,
            note:            note       || null,
            location:        room       || null,
          },
        });

        // Into a room: items counted by quantity keep a count per room; tracked units carry the room.
        if (room && capturedCounted && !capturedTracked) await addToRoom(tx, capturedItemId, Math.trunc(quantityAdded), room);
        // In a condition: items counted by quantity keep a count per condition; tracked units carry it.
        if (capturedCounted) await addToCondition(tx, capturedItemId, Math.trunc(quantityAdded), condition);

        const updated = await tx.inventoryItem.update({
          where: { id: capturedItemId },
          data:  { quantity: nextQty, status: nextStatus },
        });

        // Generate entity code slots for restocked units
        const existingCount = await tx.assetInstance.count({
          where: { inventoryItemId: capturedItemId },
        });

        await tx.assetInstance.createMany({
          data: Array.from({ length: Math.trunc(quantityAdded) }).map((_, i) => ({
            inventoryItemId: capturedItemId,
            entityCode:      `${capturedItemCode ?? capturedItemId.slice(-6)}-${String(existingCount + i + 1).padStart(2, "0")}`,
            status:          "AVAILABLE" as const,
            condition,
            location:        capturedTracked && room ? room : null,
          })),
          skipDuplicates: true,
        });

        await refreshStatus(tx, capturedItemId);   // low / out of stock from usable (non-faulty) stock
        return { restock, updated };
      });

      await logActivity({
        type:       "INVENTORY_RESTOCK_ADDED",
        title:      `Restock: ${result.updated.name}`,
        details:    `+${Math.trunc(quantityAdded)}${capturedUnit ? ` ${capturedUnit}` : ""} ${CONDITION_LABEL[condition]} at ${siteName}${room ? ` (into ${room})` : ""}. New qty: ${result.updated.quantity}.`,
        actorEmail: profile?.email ?? null,
        entityType: "INVENTORY_ITEM",
        entityId:   result.updated.id,
      });

      redirect(`/store/sites/${siteId}/restocks?success=${encodeURIComponent("Item restocked successfully")}`);
    } catch (e) {
      if (isRedirectError(e)) throw e;   // the success redirect above is not an error
      console.error("[RESTOCK]", e);
      redirect(`/store/sites/${siteId}/restock?error=${encodeURIComponent("Could not restock item")}`);
    }
  }

  return (
    <RestockInventoryItemClient
      site={site}
      items={items as any}
      rooms={roomOptions}
      action={restockItem}
    />
  );
}
