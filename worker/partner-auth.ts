import { z } from "zod";
import { digest, token } from "./admin-auth";
import { dummyPasswordHash, hashPassword, validNewPassword, verifyPassword } from "./admin-password";
import { countAttempt } from "./customer-auth";
import type { PartnerKind } from "../shared/partner-domains";

export const partnerEmail = z.string().trim().max(254).toLowerCase().pipe(z.email());
export const partnerToken = /^[a-f0-9]{64}$/;
export const partnerSessionSeconds = 8 * 60 * 60;
export const invitationSeconds = 24 * 60 * 60;
export const partnerNow = () => Math.floor(Date.now() / 1000);

export function partnerIdentity(db: D1Database, kind: PartnerKind, cookie?: string) {
  if (!cookie || !partnerToken.test(cookie)) return null;
  return db.prepare(`SELECT a.resource_id AS id, a.email FROM partner_sessions s
    JOIN partner_accounts a ON a.resource_id=s.resource_id AND a.credential_version=s.credential_version
    JOIN ops_resources r ON r.id=a.resource_id AND r.kind=a.kind
    WHERE s.token_hash=? AND a.kind=? AND a.password_hash IS NOT NULL AND s.expires_at>?`)
    .bind(digest(cookie), kind, partnerNow()).first<{ id: string; email: string }>();
}

export async function partnerAuthAttempt(db: D1Database, kind: PartnerKind, ip: string, email: string) {
  const at = partnerNow();
  return await countAttempt(db, `partner:ip:${digest(ip)}`, 20, at)
    && await countAttempt(db, `partner:${kind}:email:${digest(email)}`, 8, at);
}

export async function activatePartner(db: D1Database, kind: PartnerKind, email: string, invitation: string, password: string) {
  if (!partnerToken.test(invitation) || !validNewPassword(password)) return false;
  const invitationHash = digest(invitation);
  const pending = await db.prepare(`SELECT resource_id FROM partner_accounts WHERE kind=? AND email=?
    AND invitation_hash=? AND invitation_expires_at>?`)
    .bind(kind, email, invitationHash, partnerNow()).first<{ resource_id: string }>();
  if (!pending) return false;
  const changed = await db.prepare(`UPDATE partner_accounts SET password_hash=?, invitation_hash=NULL, invitation_expires_at=NULL
    WHERE resource_id=? AND kind=? AND email=? AND invitation_hash=? AND invitation_expires_at>?`)
    .bind(hashPassword(password), pending.resource_id, kind, email, invitationHash, partnerNow()).run();
  return changed.meta.changes === 1;
}

export async function signInPartner(db: D1Database, kind: PartnerKind, email: string, password: string) {
  const account = await db.prepare(`SELECT a.resource_id, a.password_hash, a.credential_version FROM partner_accounts a
    JOIN ops_resources r ON r.id=a.resource_id AND r.kind=a.kind WHERE a.kind=? AND a.email=?`)
    .bind(kind, email).first<{ resource_id: string; password_hash: string | null; credential_version: number }>();
  if (!verifyPassword(password, account?.password_hash ?? dummyPasswordHash) || !account?.password_hash) return null;
  const raw = token();
  const saved = await db.prepare(`INSERT INTO partner_sessions (token_hash,resource_id,credential_version,expires_at)
    SELECT ?,resource_id,credential_version,? FROM partner_accounts
    WHERE resource_id=? AND credential_version=? AND password_hash IS NOT NULL`)
    .bind(digest(raw), partnerNow() + partnerSessionSeconds, account.resource_id, account.credential_version).run();
  return saved.meta.changes === 1 ? raw : null;
}

export async function expirePartnerSessions(db?: D1Database) {
  await db?.prepare("DELETE FROM partner_sessions WHERE expires_at<=?").bind(partnerNow()).run();
}
