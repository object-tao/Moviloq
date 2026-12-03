import { Hono } from "hono";
import { digest, token } from "./admin-auth";
import { db, view, value, actor, reason, type OpsEnv, type OpsContext } from "./ops-context";
import { getResource, guard, mutate, OpsError } from "./ops-store";
import { form, field, h, link, page, panel, reasonField, submit, t, type View } from "./ops-view";
import { invitationSeconds, partnerEmail, partnerNow } from "./partner-auth";
import { partnerOrigins, type PartnerKind } from "../shared/partner-domains";
import type { ResourceRow } from "../shared/operations";

type AccountRow = { email: string; active: number; invitation_expires_at: number | null };
const getAccount = (database: D1Database, id: string) => database.prepare(
  "SELECT email,password_hash IS NOT NULL AS active,invitation_expires_at FROM partner_accounts WHERE resource_id=?",
).bind(id).first<AccountRow>();
const kindAllowed = (kind: string): kind is PartnerKind => kind === "driver" || kind === "fleet";

export async function partnerAccountPanel(c: OpsContext, row: ResourceRow) {
  if (c.get("role") !== "owner" || !kindAllowed(row.kind)) return "";
  const v = view(c);
  const account = await getAccount(db(c), row.id);
  const status = account?.active ? ["已激活", "Active"] as const
    : (account?.invitation_expires_at ?? 0) > partnerNow() ? ["待激活", "Awaiting activation"] as const
      : ["未开通或已停用", "Inactive"] as const;
  const notice = t(v, ["请把一次性激活码私下交给已核实身份的合作方。重新发码会注销旧会话，停用会撤销该档案的登录权限。", "Share the single-use activation code privately with the verified partner. Reissuing a code signs the partner out. Disabling revokes access."]);
  const path = `/ops/resource/${row.id}/partner-account`;
  const controls = form(v, path,
    field(v, { key: "email", label: ["登录邮箱", "Sign-in email"], type: "email", required: true, max: 254 }, account?.email)
    + reasonField(v) + submit(v, account ? ["重新生成激活码", "Reissue activation code"] : ["生成激活码", "Create activation code"], "action", "invite")
    + (account ? submit(v, ["停用账号", "Disable account"], "action", "disable") : ""));
  return panel(t(v, ["承运方登录账号", "Partner sign-in account"]), `<div class="pad"><strong>${h(t(v,status))}</strong><p>${h(notice)}</p></div>` + controls);
}

function activationPage(v: View, row: ResourceRow, activationUrl: string, email: string, code: string) {
  const title = t(v, ["一次性激活码", "Single-use activation code"]);
  const content = `<div class="pad"><p>${h(t(v, ["激活码有效期为 24 小时。请现在复制并私下交给合作方。离开此页后可重新生成。", "The code expires after 24 hours. Copy it now and share it privately. Leaving this page requires generating a new code."]))}</p>
    <p>${h(email)}</p><p><code style="overflow-wrap:anywhere">${h(code)}</code></p>
    <p>${link(activationUrl, t(v, ["打开合作方激活页面", "Open partner activation"]))}</p></div>`;
  return page(v, row.kind, title, panel(row.name, content), "", link(`/ops/resource/${row.id}`, t(v, ["返回档案", "Back to record"]), "button-link"));
}

export const partnerAccountRoutes = new Hono<OpsEnv>();
partnerAccountRoutes.post("/ops/resource/:id/partner-account", async c => {
  if (c.get("role") !== "owner") throw new OpsError("FORBIDDEN", 403);
  const row = await getResource(db(c), c.req.param("id"));
  const kind = row.kind;
  if (!kindAllowed(kind)) throw new OpsError("INVALID_INPUT");
  const why = reason(c);
  const account = await getAccount(db(c), row.id);
  const action = value(c, "action");
  if (action === "disable") {
    if (!account) throw new OpsError("NOT_FOUND", 404);
    await mutate(db(c), c.get("revision"), actor(c), { action: "partner.disabled", type: kind, id: row.id, reason: why }, [
      { sql: `DELETE FROM partner_accounts WHERE resource_id=? AND ${guard}`, values: [row.id] },
    ]);
    return c.redirect(`/ops/resource/${row.id}?saved=1`, 303);
  }
  if (action !== "invite") throw new OpsError("INVALID_INPUT");
  const email = partnerEmail.parse(value(c, "email"));
  const duplicate = await db(c).prepare("SELECT resource_id FROM partner_accounts WHERE kind=? AND email=? AND resource_id<>?")
    .bind(kind, email, row.id).first();
  if (duplicate) throw new OpsError("DUPLICATE_RECORD", 409);
  const raw = token();
  await mutate(db(c), c.get("revision"), actor(c), { action: "partner.invited", type: kind, id: row.id, reason: why }, [
    { sql: `INSERT INTO partner_accounts (resource_id,kind,email,invitation_hash,invitation_expires_at)
      SELECT ?,?,?,?,? WHERE ${guard}
      ON CONFLICT(resource_id) DO UPDATE SET email=excluded.email,password_hash=NULL,
      invitation_hash=excluded.invitation_hash,invitation_expires_at=excluded.invitation_expires_at,
      credential_version=partner_accounts.credential_version+1`,
      values: [row.id, kind, email, digest(raw), partnerNow()+invitationSeconds] },
    { sql: `DELETE FROM partner_sessions WHERE resource_id=? AND ${guard}`, values: [row.id] },
  ]);
  c.header("Cache-Control", "no-store");
  const portal = c.env.ENVIRONMENT === "production" ? partnerOrigins[kind] : `http://127.0.0.1:5173/${kind}`;
  return c.html(activationPage(view(c), row, `${portal}/activate`, email, raw), 201);
});
