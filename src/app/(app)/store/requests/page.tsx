import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireCurrentProfile } from "@/lib/auth";
import { seesAllRequests } from "@/lib/approvals";
import { loadRequests } from "../approvals/data";
import RequestsClient from "../approvals/RequestsClient";

// Logistics officer (and master admins): every request, approved or not.
export default async function AllRequestsPage({ searchParams }: { searchParams?: Promise<{ request?: string }> }) {
  const me = await requireCurrentProfile();
  if (!seesAllRequests(me)) redirect("/store");
  const sp = (await searchParams) ?? {};
  const [rows, warehouses] = await Promise.all([
    loadRequests({}, 500),
    prisma.inventorySite.findMany({ where: { isDeleted: false }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  return <RequestsClient mode="all" rows={rows} meId={me.id} canSeeAll focusId={sp.request ?? null} warehouses={warehouses} />;
}
