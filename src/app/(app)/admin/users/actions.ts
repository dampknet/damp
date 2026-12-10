"use server";

import { prisma }            from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import { logActivity }       from "@/lib/activity";
import { revalidatePath }    from "next/cache";
import { sendSetPasswordEmail, sendCompanyAccessEmail } from "@/lib/mailer";
import crypto                from "crypto";
import bcrypt                from "bcryptjs";
import { validatePassword }  from "@/lib/passwords";
import { getCompanyDomain }  from "@/lib/system-config";
import { describeAccess }    from "@/lib/access";

const VALID_ROLES = ["ADMIN", "EDITOR", "VIEWER"];

async function isCompanyEmail(email: string): Promise<boolean> {
  const domain = await getCompanyDomain();
  return email.toLowerCase().endsWith(`@${domain}`);
}

async function requireMaster() {
  const me = await getCurrentProfile();
  if (!me?.isMasterAdmin) throw new Error("Only a master admin can do this.");
  return me;
}

async function activeMasterCount() {
  return prisma.userProfile.count({ where: { isMasterAdmin: true, isSuspended: false } });
}

async function getTarget(userId: string) {
  const target = await prisma.userProfile.findUnique({
    where:  { id: userId },
    select: { id: true, email: true, role: true, isMasterAdmin: true, isSuspended: true, isEmergency: true, passwordHash: true },
  });
  if (!target) throw new Error("User not found.");
  return target;
}

async function securityLog(actor: string, title: string, details: string, targetId: string) {
  await logActivity({
    type:       "SYSTEM_EVENT",
    title,
    details,
    actorEmail: actor,
    entityType: "SECURITY",
    entityId:   targetId,
  });
}

export async function addUser(email: string, fullName: string, role: string) {
  const me = await requireMaster();

  const normalizedEmail = email.toLowerCase().trim();
  if (!VALID_ROLES.includes(role)) throw new Error("Invalid role.");

  const existing = await prisma.userProfile.findUnique({
    where:  { email: normalizedEmail },
    select: { id: true },
  });
  if (existing) throw new Error("A user with this email already exists.");

  const created = await prisma.userProfile.create({
    data: {
      email:    normalizedEmail,
      fullName: fullName.trim(),
      role:     role as any,
    },
  });

  try {
    if (await isCompanyEmail(normalizedEmail)) {
      await sendCompanyAccessEmail(normalizedEmail, fullName);
    } else {
      const token       = crypto.randomBytes(32).toString("hex");
      const expires     = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const setPassLink = `${process.env.NEXTAUTH_URL}/auth/set-password?token=${token}&email=${encodeURIComponent(normalizedEmail)}`;

      await prisma.passwordResetToken.create({
        data: { email: normalizedEmail, token, expires },
      });

      await sendSetPasswordEmail(normalizedEmail, setPassLink, fullName);
    }
  } catch (err) {
    console.error("[INVITE EMAIL]", err);
  }

  await securityLog(me.email, `User added: ${normalizedEmail}`, `Role: ${role}. Added by ${me.email}.`, created.id);
  revalidatePath("/admin/users");
}

export async function removeUser(userId: string) {
  const me     = await requireMaster();
  const target = await getTarget(userId);

  if (target.id === me.id) throw new Error("You cannot remove yourself.");
  if (target.isMasterAdmin && !target.isSuspended && (await activeMasterCount()) <= 1) {
    throw new Error("You cannot remove the last active master admin.");
  }

  await prisma.userProfile.delete({ where: { id: userId } });

  await securityLog(me.email, `User removed: ${target.email}`, `Removed by ${me.email}.`, userId);
  revalidatePath("/admin/users");
}

export async function updateUserRole(userId: string, role: string) {
  const me     = await requireMaster();
  const target = await getTarget(userId);

  if (!VALID_ROLES.includes(role)) throw new Error("Invalid role.");
  if (target.isMasterAdmin && role !== "ADMIN") {
    throw new Error("Remove master admin access before changing this user's role.");
  }
  if (target.role === role) return;

  await prisma.userProfile.update({
    where: { id: userId },
    data:  { role: role as any },
  });

  await securityLog(me.email, `Role changed: ${target.email}`, `${target.role} → ${role}. Changed by ${me.email}.`, userId);
  revalidatePath("/admin/users");
}

export async function setMasterAdmin(userId: string, makeMaster: boolean) {
  const me     = await requireMaster();
  const target = await getTarget(userId);

  if (makeMaster) {
    if (target.isSuspended) throw new Error("Reinstate this account before making it a master admin.");
    await prisma.userProfile.update({
      where: { id: userId },
      data:  { isMasterAdmin: true, role: "ADMIN" },
    });
    await securityLog(me.email, `Master admin granted: ${target.email}`, `Granted by ${me.email}. Role set to ADMIN.`, userId);
  } else {
    if (!target.isMasterAdmin) return;
    if ((await activeMasterCount()) <= 1) {
      throw new Error("There must always be at least one active master admin.");
    }
    await prisma.userProfile.update({
      where: { id: userId },
      data:  { isMasterAdmin: false },
    });
    await securityLog(me.email, `Master admin removed: ${target.email}`, `Removed by ${me.email}. Role remains ADMIN.`, userId);
  }

  revalidatePath("/admin/users");
}

export async function suspendUser(userId: string, reason: string) {
  const me     = await requireMaster();
  const target = await getTarget(userId);
  const why    = reason.trim();

  if (target.id === me.id) throw new Error("You cannot suspend yourself.");
  if (!why)                throw new Error("Please give a reason for the suspension.");
  if (target.isMasterAdmin && (await activeMasterCount()) <= 1) {
    throw new Error("You cannot suspend the last active master admin.");
  }

  await prisma.userProfile.update({
    where: { id: userId },
    data: {
      isSuspended:   true,
      suspendedAt:   new Date(),
      suspendedBy:   me.email,
      suspendReason: why,
    },
  });

  await securityLog(me.email, `Account suspended: ${target.email}`, `Reason: ${why}. Suspended by ${me.email}.`, userId);
  revalidatePath("/admin/users");
}

export async function reinstateUser(userId: string) {
  const me     = await requireMaster();
  const target = await getTarget(userId);

  await prisma.userProfile.update({
    where: { id: userId },
    data: {
      isSuspended:      false,
      suspendedAt:      null,
      suspendedBy:      null,
      suspendReason:    null,
      failedLoginCount: 0,
      lockedUntil:      null,
    },
  });

  await securityLog(me.email, `Account reinstated: ${target.email}`, `Reinstated by ${me.email}.`, userId);
  revalidatePath("/admin/users");
}

export async function unlockUser(userId: string) {
  const me     = await requireMaster();
  const target = await getTarget(userId);

  await prisma.userProfile.update({
    where: { id: userId },
    data:  { failedLoginCount: 0, lockedUntil: null },
  });

  await securityLog(me.email, `Account unlocked: ${target.email}`, `Unlocked early by ${me.email}.`, userId);
  revalidatePath("/admin/users");
}

function parseExpiry(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  if (isNaN(date.getTime())) throw new Error("Invalid expiry date.");
  if (date.getTime() <= Date.now()) throw new Error("The expiry date must be in the future.");
  return date;
}

export async function createEmergencyAccount(input: {
  email:       string;
  fullName:    string;
  role:        string;
  password:    string;
  expiresAt:   string | null;
  mustChange:  boolean;
}) {
  const me    = await requireMaster();
  const email = input.email.toLowerCase().trim();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email or username in email format.");
  if (!VALID_ROLES.includes(input.role))           throw new Error("Invalid role.");

  const rule = validatePassword(input.password);
  if (rule) throw new Error(rule);

  const expiresAt = parseExpiry(input.expiresAt);

  const existing = await prisma.userProfile.findUnique({ where: { email }, select: { id: true } });
  if (existing) throw new Error("A user with this email already exists. Use Set Password on their row instead.");

  const created = await prisma.userProfile.create({
    data: {
      email,
      fullName:           input.fullName.trim() || "Created Account",
      role:               input.role as any,
      passwordHash:       await bcrypt.hash(input.password, 12),
      isEmergency:        true,
      accessExpiresAt:    expiresAt,
      mustChangePassword: input.mustChange,
    },
  });

  await securityLog(
    me.email,
    `Account created: ${email}`,
    `Role: ${input.role}. ${expiresAt ? `Expires ${expiresAt.toISOString()}.` : "No expiry."} Must change password: ${input.mustChange ? "yes" : "no"}. Created by ${me.email}.`,
    created.id,
  );
  revalidatePath("/admin/users");
}

export async function setLocalPassword(userId: string, password: string, mustChange: boolean) {
  const me     = await requireMaster();
  const target = await getTarget(userId);

  const rule = validatePassword(password);
  if (rule) throw new Error(rule);

  const isSelf = target.id === me.id;

  await prisma.userProfile.update({
    where: { id: userId },
    data: {
      passwordHash:       await bcrypt.hash(password, 12),
      mustChangePassword: isSelf ? false : mustChange,
      failedLoginCount:   0,
      lockedUntil:        null,
    },
  });

  await securityLog(
    me.email,
    `${target.passwordHash ? "Local password reset" : "Local password set"}: ${target.email}`,
    `Set by ${me.email}. Must change on next sign-in: ${!isSelf && mustChange ? "yes" : "no"}.`,
    userId,
  );
  revalidatePath("/admin/users");
}

export async function removeLocalPassword(userId: string) {
  const me     = await requireMaster();
  const target = await getTarget(userId);

  if (!target.passwordHash) return;
  if (target.id === me.id) throw new Error("You cannot remove your own password — it is your backup way in.");
  if (target.isEmergency)  throw new Error("Created accounts only sign in with a password. Remove the account instead.");

  await prisma.userProfile.update({
    where: { id: userId },
    data:  { passwordHash: null, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null },
  });

  await securityLog(me.email, `Local password removed: ${target.email}`, `Removed by ${me.email}. User can now only sign in via SSO.`, userId);
  revalidatePath("/admin/users");
}

export async function setAccessExpiry(userId: string, expiresAt: string | null) {
  const me     = await requireMaster();
  const target = await getTarget(userId);

  if (target.id === me.id) throw new Error("You cannot set an expiry on your own account.");

  const date = parseExpiry(expiresAt);

  await prisma.userProfile.update({
    where: { id: userId },
    data:  { accessExpiresAt: date },
  });

  await securityLog(
    me.email,
    `Access expiry ${date ? "set" : "cleared"}: ${target.email}`,
    date ? `Expires ${date.toISOString()}. Set by ${me.email}.` : `Expiry removed by ${me.email}.`,
    userId,
  );
  revalidatePath("/admin/users");
}

// Change a user's sign-in email (e.g. personal Gmail → company address). Password, role and every other
// setting stay as they are. Their current session (under the old email) ends; they sign in again with the new one.
export async function changeUserEmail(userId: string, newEmail: string): Promise<{ ok: boolean; message: string }> {
  const me = await getCurrentProfile();
  if (!me?.isMasterAdmin) return { ok: false, message: "Only a master admin can change emails." };

  const target = await prisma.userProfile.findUnique({ where: { id: userId }, select: { id: true, email: true } });
  if (!target) return { ok: false, message: "User not found." };

  const email = newEmail.toLowerCase().trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return { ok: false, message: "Enter a valid email address." };
  if (email === target.email.toLowerCase()) return { ok: false, message: "That is already their email." };

  const taken = await prisma.userProfile.findUnique({ where: { email }, select: { id: true } });
  if (taken) return { ok: false, message: `${email} already belongs to another user.` };

  try {
    await prisma.$transaction([
      prisma.userProfile.update({ where: { id: userId }, data: { email } }),
      // Unused "set your password" links were issued for the old address — cancel them.
      prisma.passwordResetToken.deleteMany({ where: { email: target.email } }),
    ]);
  } catch (e) {
    console.error("[CHANGE EMAIL]", e);
    return { ok: false, message: "Could not change the email. It may have just been taken by another user." };
  }

  await securityLog(
    me.email,
    `Email changed: ${target.email} → ${email}`,
    `Changed by ${me.email}. Password and access settings unchanged. Earlier history keeps the old address.`,
    userId,
  );
  revalidatePath("/admin/users");
  return { ok: true, message: `Email changed to ${email}.` };
}

// Sites / Store access and which warehouses (Full or View only). Master admins always have everything.
export async function setUserAccess(userId: string, input: {
  siteAccess: boolean; storeAccess: boolean; allStores: boolean; stores: { id: string; level: "FULL" | "VIEW" }[];
}): Promise<{ ok: boolean; message: string }> {
  const me = await getCurrentProfile();
  if (!me?.isMasterAdmin) return { ok: false, message: "Only a master admin can change access." };

  const target = await prisma.userProfile.findUnique({ where: { id: userId }, select: { id: true, email: true, isMasterAdmin: true } });
  if (!target) return { ok: false, message: "User not found." };
  if (target.isMasterAdmin) return { ok: false, message: "Master admins always have access to everything." };

  const siteAccess  = !!input?.siteAccess;
  const storeAccess = !!input?.storeAccess;
  if (!siteAccess && !storeAccess) return { ok: false, message: "Turn on Sites, Store, or both — otherwise they can't use anything." };
  const allStores   = storeAccess ? !!input?.allStores : true;

  // Only real, live warehouses; one entry each.
  const wanted = new Map<string, "FULL" | "VIEW">();
  for (const s of Array.isArray(input?.stores) ? input.stores : []) {
    if (typeof s?.id === "string" && (s.level === "FULL" || s.level === "VIEW")) wanted.set(s.id, s.level);
  }
  const live   = await prisma.inventorySite.findMany({ where: { id: { in: [...wanted.keys()] }, isDeleted: false }, select: { id: true, name: true } });
  const stores = live.map((w) => ({ id: w.id, name: w.name, level: wanted.get(w.id)! }));
  if (storeAccess && !allStores && !stores.length) return { ok: false, message: "Tick at least one warehouse, or choose All stores." };

  await prisma.$transaction([
    prisma.userProfile.update({ where: { id: userId }, data: { siteAccess, storeAccess, allStores } }),
    prisma.userStoreAccess.deleteMany({ where: { userId } }),
    ...(storeAccess && !allStores
      ? [prisma.userStoreAccess.createMany({ data: stores.map((s) => ({ userId, inventorySiteId: s.id, level: s.level })) })]
      : []),
  ]);

  const summary = describeAccess({ isMasterAdmin: false, siteAccess, storeAccess, allStores }, storeAccess && !allStores ? stores : []);
  await securityLog(me.email, `Access changed: ${target.email}`, `${summary}. Changed by ${me.email}.`, userId);
  revalidatePath("/admin/users");
  return { ok: true, message: `Access saved: ${summary}` };
}

// Request approvals: who may authorize requests (all warehouses or a list) and who is a logistics officer.
export async function setUserApprovals(userId: string, input: {
  canAuthorize: boolean; authorizeAll: boolean; sites: string[]; logistics: boolean;
}): Promise<{ ok: boolean; message: string }> {
  const me = await getCurrentProfile();
  if (!me?.isMasterAdmin) return { ok: false, message: "Only a master admin can change approvals." };

  const target = await prisma.userProfile.findUnique({ where: { id: userId }, select: { id: true, email: true } });
  if (!target) return { ok: false, message: "User not found." };

  const logistics    = !!input?.logistics;
  const canAuthorize = !!input?.canAuthorize;
  const authorizeAll = canAuthorize && !!input?.authorizeAll;
  const wanted       = [...new Set((Array.isArray(input?.sites) ? input.sites : []).filter((s) => typeof s === "string"))];
  const live         = canAuthorize && !authorizeAll
    ? await prisma.inventorySite.findMany({ where: { id: { in: wanted }, isDeleted: false }, select: { id: true, name: true } })
    : [];
  if (canAuthorize && !authorizeAll && !live.length) return { ok: false, message: "Tick at least one warehouse they can authorize for, or choose All warehouses." };

  await prisma.$transaction([
    prisma.userProfile.update({ where: { id: userId }, data: { canAuthorize, authorizeAll, isLogisticsOfficer: logistics } }),
    prisma.userAuthorizeSite.deleteMany({ where: { userId } }),
    ...(live.length ? [prisma.userAuthorizeSite.createMany({ data: live.map((w) => ({ userId, inventorySiteId: w.id })) })] : []),
  ]);

  const parts = [
    logistics ? "Logistics officer (authorizes everywhere, sees all requests)" : null,
    canAuthorize ? `Authorizer: ${authorizeAll ? "all warehouses" : live.map((w) => w.name).join(", ")}` : null,
  ].filter(Boolean);
  const summary = parts.length ? parts.join(" · ") : "Not an authorizer";
  await securityLog(me.email, `Approvals changed: ${target.email}`, `${summary}. Changed by ${me.email}.`, userId);
  revalidatePath("/admin/users");
  return { ok: true, message: summary };
}
