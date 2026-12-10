import { prisma } from "@/lib/prisma";
import { baseTemplate } from "@/lib/mailer";
import { kickOutbox } from "@/lib/alert-email";
import type { Prisma } from "@prisma/client";

// Request approvals.
//   • Authorizers: users with "Can authorize" — for all warehouses or a ticked list.
//   • Logistics officers: authorize at every warehouse, see every request, can approve on an
//     authorizer's behalf and send reminders.
//   • Stock leaves when the request is made (people can't wait for the email); the approval is a record
//     on the waybill. An authorizer making a request is approved straight away (self-authorized).

export type Authorizer = { id: string; name: string; email: string };

// Active users who may authorize requests at this warehouse.
export function authorizerWhere(siteId: string): Prisma.UserProfileWhereInput {
  return {
    isSuspended: false,
    OR: [
      { isLogisticsOfficer: true },
      { canAuthorize: true, authorizeAll: true },
      { canAuthorize: true, authorizeList: { some: { inventorySiteId: siteId } } },
    ],
    AND: [{ OR: [{ accessExpiresAt: null }, { accessExpiresAt: { gt: new Date() } }] }],
  };
}

export const personName = (u: { fullName?: string | null; email: string }) => (u.fullName || "").trim() || u.email;

export async function listAuthorizers(siteId: string): Promise<Authorizer[]> {
  const users = await prisma.userProfile.findMany({
    where:  authorizerWhere(siteId),
    select: { id: true, fullName: true, email: true },
  });
  return users.map((u) => ({ id: u.id, name: personName(u), email: u.email })).sort((a, b) => a.name.localeCompare(b.name));
}

export async function isAuthorizerAt(userId: string, siteId: string) {
  return (await prisma.userProfile.count({ where: { id: userId, ...authorizerWhere(siteId) } })) > 0;
}

// Approvals pages: authorizers, logistics officers and master admins.
export function seesApprovals(p: { isMasterAdmin: boolean; canAuthorize?: boolean | null; isLogisticsOfficer?: boolean | null } | null | undefined) {
  return !!p && (p.isMasterAdmin || !!p.canAuthorize || !!p.isLogisticsOfficer);
}
export function seesAllRequests(p: { isMasterAdmin: boolean; isLogisticsOfficer?: boolean | null } | null | undefined) {
  return !!p && (p.isMasterAdmin || !!p.isLogisticsOfficer);
}

export const APPROVAL_LABEL = { PENDING: "Awaiting approval", APPROVED: "Approved", QUERIED: "Queried" } as const;

// ── Emails ────────────────────────────────────────────────────────────────────

function esc(v: string) {
  return v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}
const appBase = () => (process.env.NEXTAUTH_URL ?? "").replace(/\/$/, "");
const fmtWhen = (d: Date) =>
  d.toLocaleString("en-GB", { timeZone: "Africa/Accra", weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

// What was requested, for emails and pages.
export async function requestSummary(groupId: string) {
  const issues = await prisma.warehouseIssue.findMany({
    where:   { groupId },
    orderBy: { createdAt: "asc" },
    select: {
      quantityTaken: true, takenBy: true, takenByContact: true, purpose: true, takenAt: true, destinationName: true,
      inventorySite: { select: { name: true } },
      inventoryItem: { select: { name: true, unit: true, uncountable: true } },
    },
  });
  if (!issues.length) return null;
  const first = issues[0];
  return {
    warehouse:   first.inventorySite.name,
    requester:   first.takenBy,
    contact:     first.takenByContact,
    purpose:     first.purpose,
    takenAt:     first.takenAt,
    destination: [...new Set(issues.map((i) => i.destinationName).filter(Boolean))].join(", "),
    items:       issues.map((i) => ({
      name: i.inventoryItem.name,
      qty:  i.inventoryItem.uncountable ? "—" : `${i.quantityTaken} ${i.inventoryItem.unit || "pcs"}`,
    })),
  };
}

function requestEmailHtml(opts: {
  heading: string; intro: string; badge: string; badgeColor: string;
  summary: NonNullable<Awaited<ReturnType<typeof requestSummary>>>;
  extraRows?: [string, string][]; link: string; button: string;
}) {
  const { summary: s } = opts;
  const cell = "padding:9px 12px;border-bottom:1px solid #f0ebe3;font-size:13px;vertical-align:top;";
  const rows: [string, string][] = [
    ["Warehouse", s.warehouse],
    ["Requested by", s.contact ? `${s.requester} (${s.contact})` : s.requester],
    ["Going to", s.destination],
    ["Purpose", s.purpose],
    ["Date", fmtWhen(s.takenAt)],
    ...(opts.extraRows ?? []),
  ].filter(([, v]) => v && String(v).trim()) as [string, string][];
  return baseTemplate(`
    <div style="display:inline-block;background:${opts.badgeColor};color:#fff;border-radius:999px;padding:3px 10px;font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;">${esc(opts.badge)}</div>
    <h1 style="font-size:20px;line-height:1.3;font-weight:700;color:#1a1814;margin:14px 0 8px;">${esc(opts.heading)}</h1>
    <p style="color:#4a4740;font-size:14px;line-height:1.55;margin:0 0 18px;">${esc(opts.intro)}</p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;border:1px solid #eee7dd;margin:0 0 16px;">
      <tr><td style="${cell}background:#faf7f2;font-size:11px;font-weight:700;color:#8b857c;text-transform:uppercase;">Item</td>
          <td style="${cell}background:#faf7f2;font-size:11px;font-weight:700;color:#8b857c;text-transform:uppercase;text-align:right;">Qty</td></tr>
      ${s.items.map((i) => `<tr><td style="${cell}color:#1a1814;">${esc(i.name)}</td><td style="${cell}color:#1a1814;text-align:right;white-space:nowrap;font-weight:600;">${esc(i.qty)}</td></tr>`).join("")}
    </table>
    <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:0 0 22px;">
      ${rows.map(([k, v]) => `<tr><td style="${cell}width:34%;color:#8b857c;">${esc(k)}</td><td style="${cell}color:#1a1814;font-weight:600;">${esc(v)}</td></tr>`).join("")}
    </table>
    <a href="${esc(opts.link)}" style="display:inline-block;background:#1a1814;color:#fff;text-decoration:none;padding:11px 22px;border-radius:10px;font-size:14px;font-weight:600;">${esc(opts.button)}</a>
  `);
}

// Queue one email (sent in the background with retries, like alert emails). Never throws.
async function queueEmail(to: string, userId: string | null, subject: string, html: string) {
  await prisma.emailOutbox.create({ data: { toEmail: to.trim().toLowerCase(), userId, kind: "APPROVAL", subject: subject.slice(0, 250), html } });
  kickOutbox();
}

// "Someone used your name as authorizer" — on a new request and on each reminder.
export async function sendApprovalEmail(requestId: string, reminder = false): Promise<{ ok: boolean; message: string }> {
  try {
    const r = await prisma.issueRequest.findUnique({
      where:  { id: requestId },
      select: { id: true, groupId: true, authorizerId: true, authorizerName: true, authorizer: { select: { email: true, alertEmail: true, isSuspended: true } } },
    });
    if (!r?.authorizer) return { ok: false, message: "The authorizer no longer has an account." };
    const summary = await requestSummary(r.groupId);
    if (!summary) return { ok: false, message: "The request has no items." };
    const to   = r.authorizer.alertEmail || r.authorizer.email;
    const html = requestEmailHtml({
      badge:      reminder ? "Reminder · approval needed" : "Approval needed",
      badgeColor: "#c8611a",
      heading:    `${summary.requester} named you as authorizer for items from ${summary.warehouse}`,
      intro:      `The items below were requested in KIMS with you as the authorizer. Please confirm by approving the request — or query it if you didn't authorize it.`,
      summary,
      link:       `${appBase()}/store/approvals?request=${r.id}`,
      button:     "Review request →",
    });
    await queueEmail(to, r.authorizerId, `KIMS · ${reminder ? "Reminder: " : ""}approve request from ${summary.warehouse} (${summary.requester})`, html);
    await prisma.issueRequest.update({
      where: { id: r.id },
      data:  reminder
        ? { reminderCount: { increment: 1 }, lastReminderAt: new Date(), emailError: null }
        : { emailSentAt: new Date(), emailError: null },
    });
    return { ok: true, message: `Email sent to ${r.authorizerName}.` };
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 300);
    console.error("[APPROVAL EMAIL]", msg);
    await prisma.issueRequest.update({ where: { id: requestId }, data: { emailError: msg } }).catch(() => {});
    return { ok: false, message: "Could not send the email." };
  }
}

// A request was queried: tell the logistics officers (email) so they can decide what to do.
export async function sendQueriedEmail(requestId: string) {
  try {
    const r = await prisma.issueRequest.findUnique({ where: { id: requestId }, select: { id: true, groupId: true, decidedByName: true, note: true } });
    if (!r) return;
    const summary = await requestSummary(r.groupId);
    if (!summary) return;
    const officers = await prisma.userProfile.findMany({
      where:  { isLogisticsOfficer: true, isSuspended: false },
      select: { id: true, email: true, alertEmail: true },
    });
    const html = requestEmailHtml({
      badge:      "Request queried",
      badgeColor: "#b91c1c",
      heading:    `${r.decidedByName ?? "The authorizer"} queried a request from ${summary.warehouse}`,
      intro:      `The items have already left the warehouse. Decide what happens next: bring them back with a return, delete the waybill, or approve it on the authorizer's behalf.`,
      summary,
      extraRows:  [["Reason", r.note ?? "—"]],
      link:       `${appBase()}/store/requests?request=${r.id}`,
      button:     "Open all requests →",
    });
    for (const o of officers) {
      await queueEmail(o.alertEmail || o.email, o.id, `KIMS · Request queried: ${summary.warehouse} (${summary.requester})`, html);
    }
  } catch (e) {
    console.error("[QUERIED EMAIL]", (e as Error).message);
  }
}
