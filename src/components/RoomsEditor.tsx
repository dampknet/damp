"use client";

import { Plus, X } from "lucide-react";

export type RoomRowInput = { location: string; quantity: number };

// How many of an item are in each room of the warehouse. The item's quantity is the total;
// whatever the rooms don't cover shows as "no location".
export default function RoomsEditor({
  rooms, onChange, total, unit, options, dark, onSetTotal,
}: {
  rooms:      RoomRowInput[];
  onChange:   (rooms: RoomRowInput[]) => void;
  total:      number;
  unit:       string;
  options:    string[];          // room names already used in this warehouse
  dark:       boolean;
  onSetTotal: (n: number) => void;
}) {
  const sum  = rooms.reduce((s, r) => s + (Number.isFinite(r.quantity) && r.quantity > 0 ? Math.floor(r.quantity) : 0), 0);
  const left = (Number.isFinite(total) ? total : 0) - sum;
  const set  = (i: number, patch: Partial<RoomRowInput>) => onChange(rooms.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const box   = dark ? "rounded-xl border border-white/10 bg-white/5 p-4" : "rounded-xl border border-[#e7dfd4] bg-[#fffdfa] p-4";
  const input = dark
    ? "rounded-lg border border-white/10 bg-[#101720] px-2.5 py-2 text-sm text-slate-100 outline-none"
    : "rounded-lg border border-[#ddd5c9] bg-white px-2.5 py-2 text-sm outline-none";
  const muted = dark ? "text-slate-500" : "text-[#8b857c]";

  return (
    <div className={box}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className={dark ? "text-sm font-semibold text-slate-100" : "text-sm font-semibold text-[#1a1814]"}>Locations in this warehouse</div>
        <div className={`text-[11px] ${muted}`}>Where the {total} {unit} are kept. Leave empty if not kept in a set location.</div>
      </div>

      {rooms.length > 0 && (
        <div className="mt-3 space-y-2">
          {rooms.map((r, i) => (
            <div key={i} className="flex items-center gap-2">
              <input value={r.location} onChange={(e) => set(i, { location: e.target.value })} maxLength={120}
                list="rooms-editor-options" autoComplete="off" placeholder="e.g. Room 2" aria-label={`Location ${i + 1}`}
                className={`min-w-0 flex-1 ${input}`} />
              <input type="number" min={0} value={Number.isFinite(r.quantity) ? r.quantity : ""} aria-label={`Quantity in location ${i + 1}`}
                onChange={(e) => set(i, { quantity: e.target.value === "" ? NaN : Number(e.target.value) })}
                className={`w-24 text-center font-bold ${input}`} />
              <button type="button" onClick={() => onChange(rooms.filter((_, j) => j !== i))} aria-label={`Remove location ${i + 1}`}
                className={`rounded-lg p-2 ${dark ? "text-slate-400 hover:text-rose-400" : "text-[#8b857c] hover:text-rose-600"}`}>
                <X size={15} />
              </button>
            </div>
          ))}
        </div>
      )}
      <datalist id="rooms-editor-options">{options.map((o) => <option key={o} value={o} />)}</datalist>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={() => onChange([...rooms, { location: "", quantity: Math.max(0, left) }])}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold ${
            dark ? "border-white/10 text-slate-200 hover:bg-white/5" : "border-[#ddd5c9] text-[#1a1814] hover:bg-[#f5f2ed]"}`}>
          <Plus size={13} /> Add location
        </button>
        {rooms.length > 0 && (left >= 0 ? (
          <span className={`text-xs ${muted}`}>
            In locations: <b>{sum}</b> · No location: <b>{left}</b>
          </span>
        ) : (
          <span className="flex flex-wrap items-center gap-2 text-xs font-semibold text-rose-600">
            Locations add up to {sum}, more than the quantity ({total}).
            <button type="button" onClick={() => onSetTotal(sum)} className="rounded-md border border-rose-300 px-2 py-0.5 hover:bg-rose-50">
              Set quantity to {sum}
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}
