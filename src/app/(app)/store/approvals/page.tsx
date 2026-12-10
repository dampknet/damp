import { redirect } from "next/navigation";
import { requireCurrentProfile } from "@/lib/auth";
import { seesAllRequests, seesApprovals } from "@/lib/approvals";
import { loadRequests } from "./data";
import RequestsClient from "./RequestsClient";

// Requests where the signed-in user was named as the authorizer.
export default async function MyApprovalsPage({ searchParams }: { searchParams?: Promise<{ request?: string }> }) {
  const me = await requireCurrentProfile();
  if (!seesApprovals(me)) redirect("/store");
  const sp   = (await searchParams) ?? {};
  const rows = await loadRequests({ authorizerId: me.id });
  return <RequestsClient mode="mine" rows={rows} meId={me.id} canSeeAll={seesAllRequests(me)} focusId={sp.request ?? null} />;
}
