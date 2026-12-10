"use client";

import { useEffect, useState, useTransition } from "react";
import { Download, Loader2, PackageCheck, X } from "lucide-react";
import {
  getReturnDetailsMany, receiveReturnsAction, type BulkReturnLine, type ReturnDetails,
} from "@/app/(app)/store/returns/actions";

const CONDITIONS = ["NEW", "UNUSED", "USED", "FAULTY"] as const;
type Condition = (typeof CONDITIONS)[number];
const LABEL: Record<Condition, string> = { NEW: "New", UNUSED: "Unused", USED: "Used", FAULTY: "Faulty" };

type Row = {
  on:        boolean;
  qty:       number;
  condition: Condition;
  note:      string;
  room:      string;   // room it goes back into ("" = no location / units: each to its own room)
  units:     Record<string, { checked: boolean; condition: Condition }>;
};

// Return many items in one go (a waybill, or everything at a site). One alert/email per warehouse.
export default function BulkReturnDialog({
  issueIds, title, subtitle, dark, onClose, onDone,
}: {
  issueIds:  string[];
  title:     string;
  subtitle?: string;
  dark:      boolean;
  onClose:   () => void;
  onDone:    (message: string) => void;
}) {
  const [items, setItems]     = useState<ReturnDetails[] | null>(null);
  const [skipped, setSkipped] = useState(0);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [rows, setRows]       = useState<Record<string, Row>>({});
  const [returnedBy, setBy]   = useState("");
  const [error, setError]     = useState<string | null>(null);
  const [result, setResult]   = useState<{ message: string; returnIds: string[]; ok: boolean } | null>(null);
  const [downloading, setDl]  = useState(false);
  const [pending, start]      = useTransition();

  const idsKey = issueIds.join(",");
  useEffect(() => {
    let cancelled = false;
    getReturnDetailsMany(idsKey ? idsKey.split(",") : []).then((r) => {
      if (cancelled) return;
      setItems(r.items);
      setSkipped(r.skipped);
      setBy(r.items[0]?.takenBy ?? "");
      setRows(Object.fromEntries(r.items.map((d) => [d.issueId, {
        on: true, qty: d.outstanding, condition: d.defaultCondition as Condition, note: "",
        room: d.roomMode === "quantity" ? d.defaultRoom : "",
        units: Object.fromEntries(d.units.map((u) => [u.lineId, { checked: true, condition: u.condition as Condition }])),
      }])));
    }).catch(() => !cancelled && setLoadErr("Could not load the items."));
    return () => { cancelled = true; };
  }, [idsKey]);

  const set = (id: string, patch: Partial<Row>) => setRows((p) => ({ ...p, [id]: { ...p[id], ...patch } }));
  const unitsOn = (id: string) => Object.entries(rows[id]?.units ?? {}).filter(([, v]) => v.checked);

  const chosen  = (items ?? []).filter((d) => rows[d.issueId]?.on);
  const invalid = chosen.some((d) => d.tracked ? unitsOn(d.issueId).length === 0
    : !(Number.isInteger(rows[d.issueId].qty) && rows[d.issueId].qty >= 1 && rows[d.issueId].qty <= d.outstanding));
  const totalUnits = chosen.reduce((s, d) => s + (d.tracked ? unitsOn(d.issueId).length : rows[d.issueId].qty || 0), 0);
  const allOn = !!items?.length && items.every((d) => rows[d.issueId]?.on);

  const submit = () => start(async () => {
    setError(null);
    const lines: BulkReturnLine[] = chosen.map((d) => {
      const r = rows[d.issueId];
      return d.tracked
        ? { issueId: d.issueId, note: r.note, units: unitsOn(d.issueId).map(([lineId, v]) => ({ lineId, condition: v.condition })), location: r.room }
        : { issueId: d.issueId, note: r.note, quantity: r.qty, condition: r.condition, location: r.room };
    });
    const res = await receiveReturnsAction(lines, returnedBy);
    if (!res.returnIds.length) { setError(res.message); return; }
    setResult(res);
  });

  const downloadReceipt = async () => {
    if (!result) return;
    setDl(true);
    try {
      const res = await fetch(`/api/store/return-receipt?returnIds=${result.returnIds.join(",")}`);
      if (!res.ok) throw new Error();
      const blob = await res.blob();
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement("a");
      a.href = url;
      a.download = `return-receipt-${new Date().toISOString().slice(0, 10)}.docx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      alert("Could not generate the return receipt.");
    } finally {
      setDl(false);
    }
  };

  const close = () => { if (pending) return; if (result) onDone(result.message); else onClose(); };

  const muted = dark ? "text-slate-400" : "text-[#6b655d]";
  const txt   = dark ? "text-slate-100" : "text-[#1a1814]";
  const input = dark
    ? "w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-slate-100 outline-none"
    : "w-full rounded-xl border border-[#ddd5c9] bg-white px-3 py-2 text-sm outline-none";
  const small = `rounded-lg border px-2 py-1 text-xs disabled:opacity-40 ${dark ? "border-white/10 bg-[#101720] text-slate-100" : "border-[#ddd5c9] bg-white"}`;
  const label = `mb-1.5 block text-xs font-semibold ${dark ? "text-slate-300" : "text-[#1a1814]"}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className={`max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-[28px] border shadow-2xl ${dark ? "border-white/10 bg-[#0f1923]" : "border-[#e7ded3] bg-white"}`}>
        <div className="h-1 bg-[linear-gradient(90deg,#2a7d52,#10b981)]" />
        <div className="p-6">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <div className={`flex items-center gap-2 text-base font-bold ${txt}`}><PackageCheck size={18} /> {title}</div>
              {subtitle && <div className={`mt-1 text-xs ${muted}`}>{subtitle}</div>}
            </div>
            <button type="button" onClick={close} disabled={pending} aria-label="Close" className={muted}><X size={18} /></button>
          </div>

          {result ? (
            <div className="space-y-4">
              <div className={result.ok
                ? dark ? "rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-3 py-3 text-sm text-emerald-300" : "rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-3 text-sm text-emerald-700"
                : dark ? "rounded-xl border border-amber-500/20 bg-amber-500/10 px-3 py-3 text-sm text-amber-300" : "rounded-xl border border-amber-200 bg-amber-50 px-3 py-3 text-sm text-amber-800"}>
                {result.message}
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={downloadReceipt} disabled={downloading}
                  className={`inline-flex flex-1 items-center justify-center gap-2 rounded-xl border py-2.5 text-sm font-semibold ${dark ? "border-white/10 text-slate-200" : "border-[#ddd5c9] text-[#1a1814]"}`}>
                  {downloading ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Return receipt
                </button>
                <button type="button" onClick={close}
                  className="flex-1 rounded-xl bg-emerald-600 py-2.5 text-sm font-bold text-white hover:bg-emerald-700">
                  Done
                </button>
              </div>
            </div>
          ) : (
            <>
              {loadErr && <div className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">{loadErr}</div>}
              {!items && !loadErr && <div className={`flex items-center gap-2 py-8 text-sm ${muted}`}><Loader2 size={16} className="animate-spin" /> Loading…</div>}

              {items && items.length === 0 && (
                <div className={`rounded-xl border px-3 py-3 text-sm ${dark ? "border-white/10 text-slate-300" : "border-[#e0dbd2] text-[#4a4740]"}`}>
                  Nothing left to return here — everything is used or already back.
                  {skipped > 0 && ` (${skipped} item${skipped === 1 ? "" : "s"} belong to a warehouse you can't edit.)`}
                </div>
              )}

              {items && items.length > 0 && (
                <div className="space-y-4">
                  <div>
                    <label className={label}>Brought back by</label>
                    <input value={returnedBy} onChange={(e) => setBy(e.target.value)} maxLength={120} className={input} placeholder="Name of the person returning them" />
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className={label}>Items coming back ({chosen.length} of {items.length})</span>
                      <button type="button" className={`text-xs font-semibold underline ${muted}`}
                        onClick={() => setRows((p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, { ...v, on: !allOn }])))}>
                        {allOn ? "Untick all" : "Tick all"}
                      </button>
                    </div>
                    <div className={`divide-y rounded-xl border ${dark ? "divide-white/8 border-white/10" : "divide-[#eee7dd] border-[#e0dbd2]"}`}>
                      {items.map((d) => {
                        const r = rows[d.issueId];
                        if (!r) return null;
                        return (
                          <div key={d.issueId} className={`px-3 py-3 ${r.on ? "" : "opacity-50"}`}>
                            <label className="flex cursor-pointer items-start gap-3">
                              <input type="checkbox" checked={r.on} onChange={(e) => set(d.issueId, { on: e.target.checked })}
                                className="mt-0.5 h-4 w-4 accent-emerald-600" aria-label={`Return ${d.itemName}`} />
                              <span className="min-w-0 flex-1">
                                <span className={`block text-sm font-semibold [overflow-wrap:anywhere] ${txt}`}>{d.itemName}</span>
                                <span className={`block text-[11px] ${muted}`}>
                                  {d.itemCode ? `${d.itemCode} · ` : ""}issued {d.quantityTaken} {d.unit}
                                  {d.quantityUsed != null && ` · used ${d.quantityUsed}`}
                                  {d.quantityReturned > 0 && ` · back ${d.quantityReturned}`}
                                  {d.destination && ` · at ${d.destination}`}
                                  {` · ${d.returnable ? "Returnable" : "Non-returnable"}`}
                                  {issueIds.length > 1 && ` · ${d.warehouse}`}
                                </span>
                              </span>
                            </label>

                            {r.on && (
                              <div className="mt-2 space-y-2 pl-7">
                                {d.tracked ? (
                                  <div className="flex flex-wrap gap-2">
                                    {d.units.map((u) => {
                                      const v = r.units[u.lineId];
                                      return (
                                        <div key={u.lineId} className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 ${dark ? "border-white/10" : "border-[#e0dbd2]"}`}>
                                          <input type="checkbox" checked={!!v?.checked} aria-label={`Returned ${u.entityCode}`}
                                            onChange={(e) => set(d.issueId, { units: { ...r.units, [u.lineId]: { ...v, checked: e.target.checked } } })}
                                            className="h-3.5 w-3.5 accent-emerald-600" />
                                          <span className={`font-mono text-[11px] ${txt}`}>{u.entityCode}</span>
                                          <select value={v?.condition} disabled={!v?.checked} aria-label={`Condition of ${u.entityCode}`} className={small}
                                            onChange={(e) => set(d.issueId, { units: { ...r.units, [u.lineId]: { ...v, condition: e.target.value as Condition } } })}>
                                            {CONDITIONS.map((c) => <option key={c} value={c}>{LABEL[c]}</option>)}
                                          </select>
                                        </div>
                                      );
                                    })}
                                  </div>
                                ) : (
                                  <div className="flex flex-wrap items-center gap-3">
                                    <label className={`flex items-center gap-2 text-xs font-semibold ${muted}`}>
                                      Qty
                                      <input type="number" min={1} max={d.outstanding} value={r.qty}
                                        onChange={(e) => set(d.issueId, { qty: Number(e.target.value) })}
                                        className={`w-20 text-center font-bold ${small}`} />
                                      of {d.outstanding} {d.unit}
                                    </label>
                                    <label className={`flex items-center gap-2 text-xs font-semibold ${muted}`}>
                                      Condition
                                      <select value={r.condition} onChange={(e) => set(d.issueId, { condition: e.target.value as Condition })} className={small}>
                                        {CONDITIONS.map((c) => <option key={c} value={c}>{LABEL[c]}{c === d.defaultCondition ? " (as issued)" : ""}</option>)}
                                      </select>
                                    </label>
                                  </div>
                                )}
                                {d.roomMode !== "none" && d.rooms.length > 0 && (
                                  <label className={`flex items-center gap-2 text-xs font-semibold ${muted}`}>
                                    <span className="shrink-0">Back into location</span>
                                    <input value={r.room} onChange={(e) => set(d.issueId, { room: e.target.value })} maxLength={120}
                                      list={`return-rooms-${d.issueId}`} autoComplete="off"
                                      placeholder={d.roomMode === "units" ? "Same location each unit came from" : "No location"}
                                      className={`min-w-0 flex-1 ${small} py-1.5`} />
                                    <datalist id={`return-rooms-${d.issueId}`}>
                                      {d.rooms.map((x) => <option key={x} value={x} />)}
                                    </datalist>
                                  </label>
                                )}
                                <input value={r.note} onChange={(e) => set(d.issueId, { note: e.target.value })} maxLength={500}
                                  placeholder="Note for this item (optional)" className={`w-full ${small} py-1.5`} />
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    <p className={`mt-2 text-[11px] ${muted}`}>
                      Condition starts as it was when issued. Change it only if something came back different (e.g. Faulty) — it goes back onto the same item, counted under that condition.
                      {skipped > 0 && ` ${skipped} item${skipped === 1 ? " is" : "s are"} hidden because you can't edit that warehouse.`}
                    </p>
                  </div>

                  {error && <div className={dark ? "rounded-xl border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-300" : "rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"}>{error}</div>}

                  <div className="flex gap-2 pt-1">
                    <button type="button" onClick={close} disabled={pending}
                      className={`flex-1 rounded-xl border py-2.5 text-sm font-semibold ${dark ? "border-white/10 text-slate-200" : "border-[#ddd5c9] text-[#1a1814]"}`}>
                      Cancel
                    </button>
                    <button type="button" onClick={submit} disabled={pending || !returnedBy.trim() || chosen.length === 0 || invalid}
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-600 py-2.5 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
                      {pending ? <><Loader2 size={14} className="animate-spin" /> Saving…</> : `Receive ${totalUnits} unit${totalUnits === 1 ? "" : "s"} into stock`}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
