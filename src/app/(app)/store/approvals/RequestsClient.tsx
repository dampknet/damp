"use client";

import Breadcrumbs from "@/components/Breadcrumbs";
import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useThemeMode } from "@/context/ThemeContext";
import { BadgeCheck, ClipboardList, Loader2, Mail, MessageSquareWarning, Search } from "lucide-react";
import type { RequestRow } from "./data";
import { approveRequest, queryRequest, remindRequest } from "./actions";

type Filter = "ALL" | "PENDING" | "APPROVED" | "QUERIED";

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

// Shared by "My approvals" (mode "mine") and the logistics officer's "All requests" (mode "all").
export default function RequestsClient({
  mode, rows, meId, canSeeAll, focusId, warehouses = [],
}: {
  mode:       "mine" | "all";
  rows:       RequestRow[];
  meId:       string;
  canSeeAll:  boolean;     // logistics officer / master admin
  focusId:    string | null;
  warehouses?: { id: string; name: string }[];
}) {
  const { mode: theme } = useThemeMode();
  const dark   = theme === "dark";
  const router = useRouter();

  const [filter,    setFilter]    = useState<Filter>(mode === "mine" ? "PENDING" : "ALL");
  const [site,      setSite]      = useState("");
  const [q,         setQ]         = useState("");
  const [busy,      setBusy]      = useState<string | null>(null);
  const [toast,     setToast]     = useState<{ ok: boolean; text: string } | null>(null);
  const [queryFor,  setQueryFor]  = useState<RequestRow | null>(null);
  const [reason,    setReason]    = useState("");
  const [, startTransition]       = useTransition();

  const card  = dark ? "rounded-3xl border border-white/10 bg-white/5 backdrop-blur-xl" : "rounded-3xl border border-[#e0dbd2] bg-white shadow-sm";
  const muted = dark ? "text-slate-500" : "text-[#8b857c]";
  const txt   = dark ? "text-slate-100" : "text-[#1a1814]";
  const line  = dark ? "border-white/10" : "border-[#eee7dd]";
  const input = dark
    ? "rounded-xl border border-white/10 bg-[#101720] px-3 py-2 text-sm text-slate-100 outline-none"
    : "rounded-xl border border-[#ddd5c9] bg-white px-3 py-2 text-sm text-[#1a1814] outline-none";

  const counts = useMemo(() => ({
    ALL:      rows.length,
    PENDING:  rows.filter((r) => r.status === "PENDING").length,
    APPROVED: rows.filter((r) => r.status === "APPROVED").length,
    QUERIED:  rows.filter((r) => r.status === "QUERIED").length,
  }), [rows]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return rows
      .filter((r) => filter === "ALL" || r.status === filter)
      .filter((r) => !site || r.siteId === site)
      .filter((r) => !needle || [r.requester, r.department, r.purpose, r.destination, r.authorizerName, r.siteName, ...r.items.map((i) => i.name)]
        .some((v) => v?.toLowerCase().includes(needle)))
      // the request from the email link first
      .sort((a, b) => (a.id === focusId ? -1 : b.id === focusId ? 1 : 0));
  }, [rows, filter, site, q, focusId]);

  const run = (id: string, fn: () => Promise<{ ok: boolean; message: string }>) => {
    setBusy(id);
    startTransition(async () => {
      try {
        const res = await fn();
        setToast({ ok: res.ok, text: res.message });
        if (res.ok) router.refresh();
      } catch {
        setToast({ ok: false, text: "Something went wrong. Try again." });
      } finally {
        setBusy(null);
      }
    });
  };

  const submitQuery = () => {
    if (!queryFor) return;
    if (!reason.trim()) { setToast({ ok: false, text: "Say why you are querying it." }); return; }
    const target = queryFor;
    setQueryFor(null);
    run(target.id, () => queryRequest(target.id, reason));
    setReason("");
  };

  const waitingLong = (r: RequestRow) => r.status === "PENDING" && Date.now() - new Date(r.requestedAt).getTime() > 24 * 3600_000;

  const badge = (r: RequestRow) => {
    if (r.status === "APPROVED") return dark ? "bg-emerald-500/15 text-emerald-300" : "bg-emerald-50 text-emerald-700";
    if (r.status === "QUERIED")  return dark ? "bg-red-500/15 text-red-300"         : "bg-red-50 text-red-700";
    return dark ? "bg-amber-500/15 text-amber-300" : "bg-amber-50 text-amber-800";
  };
  const statusText = (r: RequestRow) =>
    r.status === "PENDING"  ? "Awaiting approval"
    : r.status === "QUERIED" ? "Queried"
    : r.selfAuthorized ? "Self-authorized"
    : r.onBehalf ? `Approved by ${r.decidedByName} for ${r.authorizerName}`
    : "Approved";

  return (
    <div className={dark ? "min-h-screen bg-[linear-gradient(135deg,#0d1117_0%,#0f1923_50%,#0d1117_100%)] text-slate-200" : "min-h-screen bg-[#f5f2ed]"}>
      <div className="mx-auto max-w-6xl px-4 py-8 md:px-6">
        <div className={`${card} p-6`}>
          <Breadcrumbs items={[{ label: "Store", href: "/store" }, { label: mode === "mine" ? "My Approvals" : "All Requests" }]} />
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className={`flex items-center gap-2 text-3xl font-semibold tracking-tight ${txt}`}>
                {mode === "mine" ? <BadgeCheck size={26} /> : <ClipboardList size={26} />}
                {mode === "mine" ? "My Approvals" : "All Requests"}
              </h1>
              <p className={`mt-2 text-sm ${muted}`}>
                {mode === "mine"
                  ? "Requests where you were named as the authorizer. Approve them, or query one you didn't authorize."
                  : "Every request and whether it has been approved. Send a reminder, or approve on the authorizer's behalf."}
              </p>
            </div>
            <div className="flex gap-2">
              {mode === "all"  && <Link href="/store/approvals" className={`rounded-xl border px-3 py-2 text-xs font-semibold ${line} ${txt}`}>My approvals</Link>}
              {mode === "mine" && canSeeAll && <Link href="/store/requests" className={`rounded-xl border px-3 py-2 text-xs font-semibold ${line} ${txt}`}>All requests</Link>}
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            {(["PENDING", "APPROVED", "QUERIED", "ALL"] as Filter[]).map((f) => (
              <button key={f} type="button" onClick={() => setFilter(f)}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                  filter === f ? "bg-[#1d5fa8] text-white" : dark ? "bg-white/5 text-slate-300 hover:bg-white/10" : "bg-[#f5f2ed] text-[#5d584f] hover:bg-[#ece6dc]"}`}>
                {f === "PENDING" ? "Awaiting" : f === "APPROVED" ? "Approved" : f === "QUERIED" ? "Queried" : "All"} ({counts[f]})
              </button>
            ))}
            {mode === "all" && warehouses.length > 1 && (
              <select value={site} onChange={(e) => setSite(e.target.value)} className={input} title="Warehouse">
                <option value="">All warehouses</option>
                {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            )}
            <div className="relative ml-auto">
              <Search size={14} className={`pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 ${muted}`} />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, item, purpose…" className={`${input} pl-8`} />
            </div>
          </div>
        </div>

        {toast && (
          <div className={`mt-4 rounded-2xl border px-4 py-3 text-sm ${toast.ok
            ? dark ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-300" : "border-emerald-200 bg-emerald-50 text-emerald-700"
            : dark ? "border-red-500/20 bg-red-500/10 text-red-300" : "border-red-200 bg-red-50 text-red-700"}`}>
            {toast.text}
          </div>
        )}

        <div className="mt-5 space-y-4">
          {shown.length === 0 && (
            <div className={`${card} p-8 text-center text-sm ${muted}`}>
              {filter === "PENDING" ? "Nothing is waiting for approval." : "No requests here."}
            </div>
          )}

          {shown.map((r) => {
            const mine      = r.authorizerId === meId;
            const canApprove = r.status !== "APPROVED" && (mine || canSeeAll);
            const isBusy    = busy === r.id;
            return (
              <div key={r.id} className={`${card} p-5 ${r.id === focusId ? "ring-2 ring-[#1d5fa8]" : ""}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className={`text-base font-semibold ${txt}`}>
                      {r.requester}{r.department ? <span className={`font-normal ${muted}`}> · {r.department}</span> : null}
                    </div>
                    <div className={`mt-0.5 text-xs ${muted}`}>
                      {r.siteName} → {r.destination || "—"} · {fmt(r.requestedAt)}{r.contact ? ` · ${r.contact}` : ""}
                    </div>
                  </div>
                  <div className="text-right">
                    <span className={`inline-block rounded-full px-2.5 py-1 text-[11px] font-bold ${badge(r)}`}>{statusText(r)}</span>
                    {waitingLong(r) && <div className={`mt-1 text-[11px] font-semibold ${dark ? "text-red-300" : "text-red-700"}`}>Waiting more than a day</div>}
                  </div>
                </div>

                <div className={`mt-3 overflow-hidden rounded-xl border ${line}`}>
                  <table className="w-full text-sm">
                    <tbody>
                      {r.items.map((i, n) => (
                        <tr key={n} className={n ? `border-t ${line}` : ""}>
                          <td className={`px-3 py-2 ${txt}`}>{i.name}</td>
                          <td className={`px-3 py-2 text-right font-semibold whitespace-nowrap ${txt}`}>{i.qty}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className={`mt-3 grid gap-1 text-xs sm:grid-cols-2 ${muted}`}>
                  <div><span className="font-semibold">Purpose:</span> {r.purpose || "—"}</div>
                  <div><span className="font-semibold">Authorizer:</span> {r.authorizerName}{mine ? " (you)" : ""}</div>
                  {r.enteredBy && <div><span className="font-semibold">Entered by:</span> {r.enteredBy}</div>}
                  {r.decidedAt && <div><span className="font-semibold">{r.status === "QUERIED" ? "Queried" : "Decided"}:</span> {fmt(r.decidedAt)}{r.decidedByName ? ` by ${r.decidedByName}` : ""}</div>}
                  {r.status === "QUERIED" && r.note && <div className={`sm:col-span-2 font-semibold ${dark ? "text-red-300" : "text-red-700"}`}>Reason: {r.note}</div>}
                  {mode === "all" && r.status === "PENDING" && (
                    <div>
                      <span className="font-semibold">Reminders:</span> {r.reminderCount}{r.lastReminderAt ? ` · last ${fmt(r.lastReminderAt)}` : ""}
                      {r.emailError && <span className={dark ? "text-red-300" : "text-red-700"}> · email failed</span>}
                    </div>
                  )}
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2">
                  {canApprove && (
                    <button type="button" disabled={isBusy} onClick={() => run(r.id, () => approveRequest(r.id))}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#2a7d52] px-4 py-2 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50">
                      {isBusy ? <Loader2 size={13} className="animate-spin" /> : <BadgeCheck size={14} />}
                      {mine ? "Approve" : `Approve for ${r.authorizerName}`}
                    </button>
                  )}
                  {mine && r.status === "PENDING" && (
                    <button type="button" disabled={isBusy} onClick={() => { setReason(""); setQueryFor(r); }}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-bold disabled:opacity-50 ${dark ? "border-red-500/30 text-red-300 hover:bg-red-500/10" : "border-red-200 text-red-700 hover:bg-red-50"}`}>
                      <MessageSquareWarning size={14} /> Query
                    </button>
                  )}
                  {mode === "all" && r.status === "PENDING" && !mine && (
                    <button type="button" disabled={isBusy} onClick={() => run(r.id, () => remindRequest(r.id))}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-bold disabled:opacity-50 ${line} ${txt}`}>
                      <Mail size={14} /> Send reminder
                    </button>
                  )}
                  <Link href={`/store/sites/${r.siteId}/issue/receipt?groupId=${r.groupId}`}
                    className={`ml-auto text-xs font-semibold underline ${muted}`}>
                    Open waybill
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {queryFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm">
          <div className={`w-full max-w-md ${card} p-6`}>
            <h2 className={`text-base font-semibold ${txt}`}>Query this request</h2>
            <p className={`mt-1 text-xs ${muted}`}>
              {queryFor.requester}&apos;s request from {queryFor.siteName}. The items have already left, so the logistics officer will be told and will decide what to do.
            </p>
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} autoFocus
              placeholder="Why? e.g. I didn't authorize this" className={`${input} mt-4 w-full`} />
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={() => setQueryFor(null)} className={`flex-1 rounded-xl border py-2.5 text-sm font-semibold ${line} ${txt}`}>Cancel</button>
              <button type="button" onClick={submitQuery} className="flex-1 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:opacity-90">Send query</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
