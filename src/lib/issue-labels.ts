// Shared wording for issued items (safe for browser code: no database imports).

// What to show after "Returnable" / "Non-returnable". Non-returnable items are closed when issued,
// so they never show a "Returned" date unless something actually came back.
export function closeLabel(i: {
  expectedReturnAt: Date | string | null;
  status:           string;
  returnedAt:       Date | string | null;
  returnedBy:       string | null;
}) {
  if (!i.expectedReturnAt) return " · Closed at issue";
  if (i.status !== "RETURNED") return "";
  if (i.returnedBy === "Kept at site") return " · Kept at site";
  return i.returnedAt ? ` · Returned ${new Date(i.returnedAt).toLocaleDateString()}` : " · Returned";
}
