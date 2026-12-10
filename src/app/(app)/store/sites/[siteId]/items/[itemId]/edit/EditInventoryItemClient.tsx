"use client";

import Breadcrumbs from "@/components/Breadcrumbs";
import Link from "next/link";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useThemeMode } from "@/context/ThemeContext";
import ItemTypePicker from "@/components/ItemTypePicker";
import type { TypeOption } from "@/lib/item-type-registry";
import RoomsEditor, { type RoomRowInput } from "@/components/RoomsEditor";

export default function EditInventoryItemClient({
  site, item, instanceCount, action, typeOptions, canManageTypes, rooms: initialRooms, unitRoomsText, roomOptions, tracked,
  conditionParts = [], unitConditionsText = "",
}: {
  conditionParts?:     { condition: string; quantity: number }[];   // stock per condition now
  unitConditionsText?: string;                                      // tracked items: conditions of the units
  rooms:          RoomRowInput[];   // quantity items: count per room
  unitRoomsText:  string;           // tracked items: where the units are
  roomOptions:    string[];         // room names used in this warehouse
  tracked:        boolean;          // current type tracks units one by one
  site: { id: string; name: string; location: string | null };
  typeOptions:    TypeOption[];
  canManageTypes: boolean;
  item: {
    id:               string;
    itemType:         string;
    typeId:           string | null;
    subTypeId:        string | null;
    name:             string;
    description:      string | null;
    itemCode:         string | null;
    manufacturer:     string | null;
    model:            string | null;
    location:         string | null;
    quantity:         number;
    uncountable:      boolean;
    unit:             string | null;
    reorderLevel:     number;
    targetStockLevel: number | null;
    status:           string;
    condition:        string;
  };
  instanceCount: number;
  action: (formData: FormData) => void;
}) {
  const { mode }     = useThemeMode();
  const dark         = mode === "dark";
  const searchParams = useSearchParams();
  const error        = searchParams.get("error");

  const [typeId,      setTypeId]      = useState(item.typeId ?? "");
  const [subTypeId,   setSubTypeId]   = useState(item.subTypeId ?? "");
  const [uncountable, setUncountable] = useState(item.uncountable);
  const [quantity,    setQuantity]    = useState(item.quantity);
  const [generate,    setGenerate]    = useState(false);
  const [rooms,       setRooms]       = useState<RoomRowInput[]>(initialRooms);
  // No item in this warehouse has a location yet: just one optional Location box (no per-location table).
  const simpleLocation = roomOptions.length === 0 && initialRooms.length === 0;
  const [locText,     setLocText]     = useState("");
  // Rooms follow the type being chosen: units carry their own room when the type tracks units.
  const trackedNow   = typeOptions.find((o) => o.id === typeId)?.tracked ?? tracked;
  const roomsSum     = rooms.reduce((s, r) => s + (Number.isFinite(r.quantity) && r.quantity > 0 ? Math.floor(r.quantity) : 0), 0);
  const roomsTooMany = !uncountable && !trackedNow && roomsSum > (quantity || 0);

  // Split by condition (items counted by quantity): the main condition holds whatever the others don't.
  const [mainCond, setMainCond] = useState(item.condition || "NEW");
  const [others,   setOthers]   = useState<Record<string, number>>(() =>
    Object.fromEntries(conditionParts.filter((p) => p.condition !== (item.condition || "NEW")).map((p) => [p.condition, p.quantity])));
  const othersSum    = Object.entries(others).reduce((s, [c, n]) => s + (c !== mainCond && n > 0 ? Math.floor(n) : 0), 0);
  const splitsStock  = !uncountable && !trackedNow;
  const condTooMany  = splitsStock && othersSum > (quantity || 0);
  const changeMain = (next: string) => {
    // The old main condition keeps its count; the new main one takes the rest.
    setOthers((o) => {
      const rest = Math.max(0, (quantity || 0) - Object.entries(o).reduce((s, [c, n]) => s + (c !== mainCond && n > 0 ? n : 0), 0));
      const copy = { ...o, [mainCond]: rest };
      delete copy[next];
      return copy;
    });
    setMainCond(next);
  };

  const missingUnits = Math.max(0, Math.trunc(quantity || 0) - instanceCount);
  const canGenerate  = !uncountable && missingUnits > 0;

  const inputCls = dark
    ? "w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2.5 text-sm text-slate-100 outline-none"
    : "w-full rounded-xl border border-[#ddd5c9] bg-white px-3 py-2.5 text-sm outline-none";

  return (
    <div className={dark
      ? "min-h-screen bg-[linear-gradient(135deg,#0d1117_0%,#0f1923_50%,#0d1117_100%)] text-slate-200"
      : "min-h-screen bg-[linear-gradient(180deg,#fbf8f3_0%,#f5f2ed_48%,#f2ede5_100%)]"
    }>
      <div className="mx-auto max-w-5xl px-4 py-8 md:px-6">
        <section className={dark
          ? "relative overflow-hidden rounded-[28px] border border-white/10 bg-white/5 p-6 backdrop-blur-xl"
          : "relative overflow-hidden rounded-[28px] border border-[#e7ded3] bg-white/95 p-6 shadow-[0_16px_40px_rgba(26,24,20,0.06)]"
        }>
          <div className={dark
            ? "pointer-events-none absolute inset-x-0 top-0 h-1 bg-[linear-gradient(90deg,#1d5fa8,#3b82f6,#f97316)]"
            : "pointer-events-none absolute inset-x-0 top-0 h-1 bg-[linear-gradient(90deg,#1d5fa8,#3b82f6,#c8611a)]"
          } />

          <div className="flex flex-col gap-3">
            <Breadcrumbs className="mb-1" items={[{ label: "Store", href: "/store" }, { label: site.name, href: `/store/sites/${site.id}` }, { label: "Edit Item" }]} />
            <div className={dark
              ? "inline-flex w-fit items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.18em] text-[#f97316]"
              : "inline-flex w-fit items-center gap-2 rounded-full border border-[#eadfce] bg-[#fcfaf6] px-3 py-1 text-[11px] font-bold uppercase tracking-[0.18em] text-[#c8611a]"
            }>
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              Edit Inventory Item
            </div>
          </div>

          <h1 className={dark
            ? "mt-5 text-3xl font-semibold tracking-tight text-slate-100 md:text-4xl"
            : "mt-5 text-3xl font-semibold tracking-tight text-[#1a1814] md:text-4xl"
          }>
            Edit {item.name}
          </h1>

          {error && (
            <div className={dark
              ? "mt-5 rounded-2xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-300"
              : "mt-5 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
            }>{error}</div>
          )}

          <form action={action} className="mt-6 space-y-5">

            <ItemTypePicker siteId={site.id} options={typeOptions} canManage={canManageTypes}
              typeId={typeId} subTypeId={subTypeId} dark={dark} inputCls={inputCls}
              onChange={(t, s) => { setTypeId(t); setSubTypeId(s); }} />
            <p className={dark ? "-mt-3 text-[11px] text-slate-500" : "-mt-3 text-[11px] text-[#8b857c]"}>
              Changing the type doesn&apos;t change the existing item code.
            </p>

            <Field label="Item Name" dark={dark}>
              <input name="name" defaultValue={item.name} required
                title="Item Name" className={inputCls} />
            </Field>

            <Field label="Description" dark={dark}>
              <textarea name="description" rows={3}
                defaultValue={item.description ?? ""}
                placeholder="Optional description"
                title="Description" className={inputCls} />
            </Field>

            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Item Code" dark={dark}>
                <input name="itemCode" defaultValue={item.itemCode ?? ""}
                  placeholder="e.g. KNET-EQUIP-001" title="Item Code" className={inputCls} />
              </Field>
              <Field label="Manufacturer" dark={dark}>
                <input name="manufacturer" defaultValue={item.manufacturer ?? ""}
                  placeholder="optional" title="Manufacturer" className={inputCls} />
              </Field>
              <Field label="Model" dark={dark}>
                <input name="model" defaultValue={item.model ?? ""}
                  placeholder="optional" title="Model" className={inputCls} />
              </Field>
            </div>

            {uncountable && (
              <Field label="Location in warehouse" dark={dark}>
                <input name="location" defaultValue={item.location ?? ""} maxLength={120} list="rooms-editor-options"
                  placeholder="optional, e.g. Shelf B3, Rack 2, Container 1"
                  title="Location in warehouse" className={inputCls} />
              </Field>
            )}
            {!uncountable && trackedNow && roomOptions.length > 0 && (
              <div className={`rounded-xl border px-4 py-3 text-sm ${dark ? "border-white/10 bg-white/5 text-slate-300" : "border-[#e7dfd4] bg-[#fffdfa] text-[#5b564d]"}`}>
                <span className="font-semibold">Locations:</span> {unitRoomsText || "none set yet"}
                <span className={dark ? "text-slate-500" : "text-[#8b857c]"}> · Each unit has its own location. </span>
                <Link href={`/store/sites/${site.id}/items/${item.id}/devices`} className="font-semibold text-sky-600 hover:underline">
                  Set locations on the units page
                </Link>
              </div>
            )}
            <input type="hidden" name="roomsJson" value={JSON.stringify(simpleLocation
              ? (locText.trim() ? [{ location: locText.trim(), quantity: quantity || 0 }] : [])
              : rooms)} />

            <div className="space-y-3">
              <label className={`flex items-center gap-3 cursor-pointer w-fit rounded-xl border px-4 py-3 transition ${
                uncountable
                  ? dark ? "border-emerald-500/30 bg-emerald-500/10" : "border-emerald-300 bg-emerald-50"
                  : dark ? "border-white/10 bg-white/5" : "border-[#ddd5c9] bg-white"
              }`}>
                <input type="checkbox" name="uncountable" checked={uncountable}
                  onChange={(e) => setUncountable(e.target.checked)}
                  title="Quantity not applicable" className="h-4 w-4 rounded accent-emerald-500"
                />
                <div>
                  <div className={`text-sm font-semibold ${uncountable ? dark ? "text-emerald-300" : "text-emerald-700" : dark ? "text-slate-200" : "text-[#1a1814]"}`}>
                    Quantity not applicable (N/A)
                  </div>
                  <div className={`text-xs ${dark ? "text-slate-500" : "text-[#8b857c]"}`}>
                    Items like clamps, brackets — no trackable count.
                  </div>
                </div>
              </label>

              {!uncountable ? (
                <div className="grid gap-4 md:grid-cols-2">
                  <Field label="Quantity" dark={dark}>
                    <input name="quantity" type="number" min="0"
                      value={Number.isFinite(quantity) ? quantity : ""} required
                      onChange={(e) => setQuantity(e.target.value === "" ? 0 : Number(e.target.value))}
                      title="Quantity" className={inputCls} />
                  </Field>
                  <Field label="Unit" dark={dark}>
                    <input name="unit" defaultValue={item.unit ?? ""}
                      placeholder="e.g. pcs, rolls" title="Unit" className={inputCls} />
                  </Field>
                  {!trackedNow && simpleLocation && (
                    <div className="md:col-span-2">
                      <Field label="Location in warehouse (optional)" dark={dark}>
                        <input value={locText} onChange={(e) => setLocText(e.target.value)} maxLength={120}
                          placeholder="e.g. Room 2, Shelf B3 — leave blank if not kept in a set place"
                          title="Location in warehouse" className={inputCls} />
                      </Field>
                    </div>
                  )}
                  {!trackedNow && !simpleLocation && (
                    <div className="md:col-span-2">
                      <RoomsEditor rooms={rooms} onChange={setRooms} total={quantity || 0} unit={item.unit || "pcs"}
                        options={roomOptions} dark={dark} onSetTotal={setQuantity} />
                    </div>
                  )}
                </div>
              ) : (
                <div className="grid gap-4 md:grid-cols-2">
                  <div className={`flex items-center rounded-xl border px-3 py-2.5 ${dark ? "border-white/10 bg-white/5" : "border-[#ddd5c9] bg-[#f5f2ed]"}`}>
                    <span className={`text-sm font-bold ${dark ? "text-emerald-300" : "text-emerald-700"}`}>N/A — quantity not tracked</span>
                    <input type="hidden" name="quantity" value="0" />
                  </div>
                  <Field label="Unit (optional reference)" dark={dark}>
                    <input name="unit" defaultValue={item.unit ?? ""}
                      placeholder="e.g. pcs, sets" title="Unit" className={inputCls} />
                  </Field>
                </div>
              )}
            </div>

            <div className="grid gap-4 md:grid-cols-3">
              {!uncountable ? (
                <>
                  <Field label="Reorder Level" dark={dark}>
                    <input name="reorderLevel" type="number" min="0"
                      defaultValue={item.reorderLevel} title="Reorder Level" className={inputCls} />
                  </Field>
                  <Field label="Target Stock Level" dark={dark}>
                    <input name="targetStockLevel" type="number" min="0"
                      defaultValue={item.targetStockLevel ?? ""}
                      placeholder="optional" title="Target Stock Level" className={inputCls} />
                  </Field>
                </>
              ) : (
                <>
                  <input type="hidden" name="reorderLevel"     value="0" />
                  <input type="hidden" name="targetStockLevel" value="" />
                  <div className="md:col-span-2" />
                </>
              )}
              <Field label="Status" dark={dark}>
                <select name="status" defaultValue={item.status} title="Status" className={inputCls}>
                  <option value="AVAILABLE">AVAILABLE</option>
                  <option value="LOW_STOCK">LOW STOCK</option>
                  <option value="OUT_OF_STOCK">OUT OF STOCK</option>
                  <option value="CHECKED_OUT">CHECKED OUT</option>
                  <option value="INACTIVE">INACTIVE</option>
                </select>
              </Field>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <Field label={splitsStock ? "Main condition" : trackedNow && !uncountable ? "Condition for new units" : "Condition"} dark={dark}>
                <select name="condition" value={mainCond} onChange={(e) => changeMain(e.target.value)}
                  title="Condition" className={inputCls}>
                  <option value="NEW">NEW</option>
                  <option value="UNUSED">UNUSED</option>
                  <option value="USED">USED</option>
                  <option value="FAULTY">FAULTY</option>
                </select>
              </Field>
              {trackedNow && !uncountable && (
                <div className={`self-end rounded-xl border px-4 py-3 text-sm ${dark ? "border-white/10 bg-white/5 text-slate-300" : "border-[#e7dfd4] bg-[#fffdfa] text-[#5b564d]"}`}>
                  <span className="font-semibold">Units:</span> {unitConditionsText || "—"}
                  <span className={dark ? "text-slate-500" : "text-[#8b857c]"}> · Each unit has its own condition. </span>
                  <Link href={`/store/sites/${site.id}/items/${item.id}/devices`} className="font-semibold text-sky-600 hover:underline">
                    Change on the units page
                  </Link>
                </div>
              )}
            </div>

            {splitsStock && (
              <div className={`rounded-xl border p-4 ${dark ? "border-white/10 bg-white/5" : "border-[#e7dfd4] bg-[#fffdfa]"}`}>
                <div className={`mb-3 text-sm font-semibold ${dark ? "text-slate-100" : "text-[#1a1814]"}`}>Stock by condition</div>
                <div className="grid gap-3 sm:grid-cols-4">
                  {(["NEW", "UNUSED", "USED", "FAULTY"] as const).map((c) => (
                    <label key={c} className="block">
                      <span className={`mb-1 block text-[11px] font-semibold uppercase tracking-wide ${dark ? "text-slate-400" : "text-[#8b857c]"}`}>
                        {c}{c === mainCond ? " (main)" : ""}
                      </span>
                      {c === mainCond ? (
                        <div className={`${inputCls} font-semibold`}>{Math.max(0, (quantity || 0) - othersSum)}</div>
                      ) : (
                        <input type="number" min="0" value={others[c] ?? 0}
                          onChange={(e) => setOthers((o) => ({ ...o, [c]: Math.max(0, Math.floor(Number(e.target.value) || 0)) }))}
                          className={inputCls} title={`${c} quantity`} />
                      )}
                    </label>
                  ))}
                </div>
                <div className={`mt-2 text-xs ${condTooMany ? (dark ? "text-red-300" : "text-red-700") : dark ? "text-slate-500" : "text-[#8b857c]"}`}>
                  {condTooMany
                    ? `The other conditions add up to ${othersSum}, more than the quantity (${quantity || 0}).`
                    : "The main condition holds whatever the others don't. Faulty stock is shown but doesn't count towards low-stock alerts."}
                </div>
              </div>
            )}
            <input type="hidden" name="conditionsJson" value={JSON.stringify(others)} />

            {!uncountable && (
              <div className={`text-xs ${dark ? "text-slate-500" : "text-[#8b857c]"}`}>
                {instanceCount > 0
                  ? `${instanceCount} unit${instanceCount === 1 ? " has" : "s have"} individual entity codes.`
                  : "This item has no individual entity codes yet."}
              </div>
            )}

            {canGenerate && (
              <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition ${
                generate
                  ? dark ? "border-blue-500/40 bg-blue-500/10" : "border-blue-300 bg-blue-50"
                  : dark ? "border-white/10 bg-white/5" : "border-[#e7dfd4] bg-[#fffdf9]"
              }`}>
                <input type="checkbox" name="generateEntities" checked={generate}
                  onChange={(e) => setGenerate(e.target.checked)}
                  title="Generate entity codes" className="mt-0.5 h-4 w-4 rounded accent-blue-500" />
                <div>
                  <div className={`text-sm font-semibold ${generate ? dark ? "text-blue-300" : "text-blue-700" : dark ? "text-slate-200" : "text-[#1a1814]"}`}>
                    Generate entity codes for {missingUnits} unit{missingUnits === 1 ? "" : "s"} without one
                  </div>
                  <div className={`mt-0.5 text-xs ${dark ? "text-slate-500" : "text-[#8b857c]"}`}>
                    Each unit gets its own code (e.g. {item.itemCode || "ITEM-CODE"}-01) so it can be scanned and tracked when issued.
                  </div>
                </div>
              </label>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-2">
              <button type="submit" disabled={roomsTooMany || condTooMany} className={`disabled:cursor-not-allowed disabled:opacity-50 ${dark
                ? "rounded-xl bg-[linear-gradient(135deg,#1d5fa8,#3b82f6)] px-4 py-2.5 text-sm font-semibold text-white hover:opacity-95"
                : "rounded-xl bg-[#1a1814] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#2d2924]"
              }`}>
                Save Changes
              </button>
              <Link href={`/store/sites/${site.id}`} className={dark
                ? "rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/10"
                : "rounded-xl border border-[#ddd5c9] bg-white px-4 py-2.5 text-sm font-medium text-[#1a1814] hover:bg-[#faf7f2]"
              }>
                Cancel
              </Link>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}

function Field({ label, children, dark }: { label: string; children: React.ReactNode; dark: boolean }) {
  return (
    <label className="block">
      <div className={dark ? "mb-1 text-xs font-medium text-slate-400" : "mb-1 text-xs font-medium text-gray-600"}>{label}</div>
      {children}
    </label>
  );
}
