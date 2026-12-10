import { accessOf, storeFilter } from "@/lib/access";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import CheckedOutEquipmentClient from "./CheckedOutEquipmentClient";
import { TYPE_NAMES, typeLabel } from "@/lib/item-types";

type SearchParams = { q?: string };

export default async function GlobalCheckedOutEquipmentPage({
  searchParams,
}: {
  searchParams?: Promise<SearchParams>;
}) {
  const sp = (await searchParams) ?? {};
  const q  = (sp.q ?? "").trim();

  const profile = await getCurrentProfile();
  const role    = profile?.role ?? "VIEWER";
  const W       = storeFilter(accessOf(profile)); // warehouses this user may see

  // ✅ Read from WarehouseIssue — open issues marked as returnable
  const rawItems = await prisma.warehouseIssue.findMany({
    where: {
      status:           "OPEN",
      inventorySiteId:  W,
      expectedReturnAt: { not: null },  // only returnable items
      AND: q ? [{
        OR: [
          { takenBy:       { contains: q, mode: "insensitive" } },
          { takenByContact:{ contains: q, mode: "insensitive" } },
          { authorizedBy:  { contains: q, mode: "insensitive" } },
          { inventorySite: { name: { contains: q, mode: "insensitive" } } },
          { destinationName: { contains: q, mode: "insensitive" } },
          { inventoryItem: { name: { contains: q, mode: "insensitive" } } },
          { inventoryItem: { itemCode: { contains: q, mode: "insensitive" } } },
          {
            lines: {
              some: {
                assetInstance: { entityCode: { contains: q, mode: "insensitive" } },
              },
            },
          },
        ],
      }] : undefined,
    },
    orderBy: { takenAt: "desc" },
    select: {
      id:               true,
      quantityTaken:    true,
      takenBy:          true,
      takenByContact:   true,
      authorizedBy:     true,
      purpose:          true,
      takenAt:          true,
      destinationName:  true,
      inventoryItem: {
        select: {
          id:       true,
          name:     true,
          itemType: true,
          ...TYPE_NAMES,
          itemCode: true,
          unit:     true,
        },
      },
      inventorySite: {
        select: { id: true, name: true },
      },
      lines: {
        select: {
          assetInstance: { select: { entityCode: true, condition: true } },
        },
      },
    },
  });

  const items = rawItems.map((row) => ({
    id:               row.id,
    requesterName:    row.takenBy,
    requesterContact: row.takenByContact,
    authorizedBy:     row.authorizedBy ?? "",
    purpose:          row.purpose,
    issuedAt:         row.takenAt,
    destination:      row.destinationName,
    quantityTaken:    row.quantityTaken,
    inventoryItem: {
      name:              row.inventoryItem.name,
      itemType:          typeLabel(row.inventoryItem),
      itemCode:          row.inventoryItem.itemCode,
      unit:              row.inventoryItem.unit,
      entityCodePreview: row.lines.length > 0 ? row.lines.map((l) => l.assetInstance.entityCode).join(", ") : "N/A",
    },
    inventorySite: row.inventorySite,
  }));

  const exportRows = items.map((row, index) => ({
    No:                index + 1,
    Warehouse:         row.inventorySite.name,
    Destination:       row.destination ?? "",
    Item:              row.inventoryItem.name,
    "Item Code":       row.inventoryItem.itemCode ?? "",
    "Entity Codes":    row.inventoryItem.entityCodePreview,
    "Type":            row.inventoryItem.itemType,
    Quantity:          `${row.quantityTaken}${row.inventoryItem.unit ? ` ${row.inventoryItem.unit}` : ""}`,
    "Taken By":        row.requesterName,
    Contact:           row.requesterContact ?? "",
    "Authorized By":   row.authorizedBy,
    "Issued At":       row.issuedAt.toLocaleString("en-GB", { timeZone: "Africa/Accra" }),
  }));

  const exportCols = [
    { key: "No",              label: "No"            },
    { key: "Warehouse",       label: "Warehouse"     },
    { key: "Destination",     label: "Destination"   },
    { key: "Item",            label: "Item"          },
    { key: "Item Code",       label: "Item Code"     },
    { key: "Entity Codes",    label: "Entity Codes"  },
    { key: "Type",            label: "Type"          },
    { key: "Quantity",        label: "Quantity"      },
    { key: "Taken By",        label: "Taken By"      },
    { key: "Contact",         label: "Contact"       },
    { key: "Authorized By",   label: "Authorized By" },
    { key: "Issued At",       label: "Issued At"     },
  ];

  return (
    <CheckedOutEquipmentClient
      role={role}
      q={q}
      items={items}
      exportRows={exportRows}
      exportCols={exportCols}
    />
  );
}
