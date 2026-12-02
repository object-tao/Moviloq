import { documentTypes, type ResourceKind, type ResourceRow, type DocumentRow } from "../shared/operations";
import { resourceFields, type Field, type Label } from "./ops-fields";
import { badge, field, fields, form, h, hidden, label, link, opsCss, panel, select, submit, t, table, type FormView } from "./ops-view";
import type { PartnerKind } from "./partner-auth";

export const partnerTitle: Record<PartnerKind, Label> = {
  driver: ["司机工作台", "Driver workspace"],
  fleet: ["车队工作台", "Fleet workspace"],
};
export const resourceTitle: Record<ResourceKind, Label> = {
  fleet: ["车队资料", "Fleet profile"],
  driver: ["司机资料", "Driver profile"],
  vehicle: ["车辆资料", "Vehicle profile"],
};
export const memberTitle = { driver: ["司机列表", "Drivers"], vehicle: ["车辆列表", "Vehicles"] } as const;
export const partnerFields = (kind: ResourceKind) => resourceFields[kind].filter(item => !["source", "notes", "authorized"].includes(item.key));
export const canSubmitResource = (row: ResourceRow) => ["draft", "needs_info", "rejected"].includes(row.status);

export const partnerCss = opsCss + `
  .partner .topbar{padding:16px clamp(16px,4vw,56px)}
  .partner .brand{display:inline-flex;align-items:center;gap:11px;padding:0;color:#183d35;font-size:22px;white-space:nowrap}
  .partner .brand .mark{display:grid;place-items:center;background:#235745;color:white;border:0;width:31px;height:31px;border-radius:8px}
  .partner .topbar form{margin:0}
  .partner .account{flex-wrap:wrap}
  .partner .account button{border:1px solid #a5b6a7;border-radius:6px;background:transparent;padding:7px 10px;font:inherit;color:#183d35;cursor:pointer}
  .partner main{width:min(1100px,100%);margin:auto}
  .partner.anonymous main{width:min(560px,100%)}
  .partner .partner-nav{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:22px}
  .partner .partner-nav a{padding:10px 16px;background:#fff;border:1px solid #d2ded2;border-radius:7px;font-size:13px}
  .partner .partner-nav a[aria-current=page]{background:#245a43;color:white;border-color:#245a43}
  .partner .page-heading{padding-bottom:16px;margin-bottom:8px}
  .partner .table-scroll a,.partner .pad a:not(.button-link){text-decoration:underline;text-underline-offset:3px}
  .partner .btn-secondary{margin-left:8px}
  .partner .panel h2{font-size:16px}
  .partner .panel .note{color:#4d6357}
  .partner .badge{white-space:nowrap}
`;

export function partnerPage(v: FormView, kind: PartnerKind, title: string, content: string, options: {
  email?: string; section?: string; action?: string; notice?: string;
} = {}) {
  const root = `/${kind}`;
  const language = v.lang === "zh" ? "en" : "zh";
  const navItems: [string, Label][] = [["", resourceTitle[kind]]];
  if (kind === "fleet") navItems.push(["/drivers", memberTitle.driver], ["/vehicles", memberTitle.vehicle]);
  const nav = options.email ? `<nav class="partner-nav" aria-label="${h(t(v, ["工作台导航", "Workspace navigation"]))}">${navItems.map(([path, name]) =>
    `<a href="${root}${path}"${options.section === path ? ' aria-current="page"' : ""}>${h(t(v,name))}</a>`).join("")}</nav>` : "";
  const session = options.email ? `<span>${h(options.email)}</span>` + form(v, `${root}/logout`, `<button type="submit">${h(t(v,["退出登录", "Sign out"]))}</button>`) : "";
  const notice = options.notice ? `<div class="notice success" role="status">${h(options.notice)}</div>` : "";
  return `<!doctype html><html lang="${v.lang === "zh" ? "zh-CN" : "en"}"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>${h(title)} · Moviloq</title><link rel="stylesheet" href="${root}/styles.css">
    </head><body class="partner${options.email ? "" : " anonymous"}"><header class="topbar">
    <a class="brand" href="${root}"><span class="mark" aria-hidden="true">M</span>Moviloq</a>
    <div class="account">${link("/partners", t(v,["合作入口", "Partner access"]))}${link(`${root}/language/${language}`, language === "en" ? "English" : "中文")}${session}</div></header>
    <main>${nav}<div class="page-heading"><div><div class="eyebrow">${h(t(v,partnerTitle[kind]))}</div><h1>${h(title)}</h1></div>${options.action ?? ""}</div>
    ${notice}${content}</main></body></html>`;
}

export function signInForm(v: FormView, kind: PartnerKind, activation: boolean, error?: string, notice?: string) {
  const path = `/${kind}`;
  const title = activation ? t(v,["激活账号", "Activate account"]) : t(v,["登录", "Sign in"]);
  const input = field(v, { key: "email", label: ["登录邮箱", "Sign-in email"], type: "email", required: true, max: 254 });
  const code = activation ? field(v,{ key: "code", label: ["一次性激活码", "Single-use activation code"], required: true, max: 64 }) : "";
  const password = `<label class="field">${h(t(v,activation ? ["设置密码（15–128 字符）", "Create password (15–128 characters)"] : ["密码", "Password"]))}
    <input type="password" name="password" required maxlength="${activation ? 256 : 512}" autocomplete="${activation ? "new-password" : "current-password"}" ${activation ? 'minlength="15"' : ""}></label>`;
  const tip = t(v, activation
    ? ["请输入平台发给你的邮箱和激活码，并设置自己的密码。", "Enter the email and code provided by Moviloq, then create your password."]
    : ["首次使用请先激活账号。忘记密码时请联系平台重新发放激活码。", "Activate your account before your first sign-in. Contact Moviloq for a new code if you forget your password."]);
  const body = `<div class="pad"><p class="note">${h(tip)}</p></div>`
    + form(v,`${path}/${activation ? "activate" : "login"}`,input+code+password+submit(v,activation ? ["激活", "Activate"] : ["登录", "Sign in"]))
    + `<div class="pad">${link(`${path}/${activation ? "login" : "activate"}`,t(v,activation ? ["返回登录", "Back to sign-in"] : ["首次激活账号", "Activate account"]))}</div>`;
  return partnerPage(v, kind, title, (error ? `<div class="notice" role="alert">${h(error)}</div>` : "")
    + panel(t(v,partnerTitle[kind]),body), { notice });
}

export function profileForm(v: FormView, path: string, kind: ResourceKind, row?: ResourceRow) {
  const name: Field = { key: "name", label: ["显示名称", "Display name"], required: true, max: 160 };
  const data = row ? JSON.parse(row.data_json) : { country: "DE" };
  const consent = row ? "" : `<label class="check wide"><input type="checkbox" name="consent" required>${h(t(v,["我已获授权提交这些资料。", "I am authorized to submit these details."]))}</label>`;
  return form(v,path,(row ? hidden("version",row.version) : "")+fields(v,[name,...partnerFields(kind)],{...data,name:row?.name})+consent+submit(v));
}

export function documentPanel(v: FormView, path: string, row: ResourceRow, documents: DocumentRow[], writable: boolean) {
  const rows = documents.map(doc => [
    h(label(v,doc.document_type)), badge(v,doc.status), h(doc.expires_on),
    link(`${path}/documents/${encodeURIComponent(doc.id)}`,doc.filename),
  ]);
  const upload = writable ? form(v,`${path}/documents`,hidden("version",row.version)
    + field(v,{ key:"document_type", label:["资料类型", "Document type"], type:"select", options:documentTypes })
    + `<label class="field">${h(t(v,["有效期至（日期）", "Valid until (date)"]))}<input name="expires_on" type="date" required></label>
      <label class="field">${h(t(v,["附件（PDF、PNG、JPEG，最大 512 KiB）", "Attachment (PDF, PNG or JPEG, up to 512 KiB)"]))}
      <input name="file" type="file" accept="application/pdf,image/png,image/jpeg" required></label>`
    + submit(v,["上传资料", "Upload document"]),true) : "";
  return panel(t(v,["证件与附件", "Documents"]),table(v,[
    ["类型", "Type"], ["审核状态", "Status"], ["有效期至", "Valid until"], ["附件", "File"],
  ],rows)+upload);
}

export function pairingPanel(v: FormView, path: string, row: ResourceRow, drivers: {id:string;name:string}[], currentName?: string) {
  const current = currentName ? `<p class="note">${h(t(v,["当前关联司机", "Current driver"]))} · ${h(currentName)}</p>` : "";
  return panel(t(v,["司机与车辆关联", "Driver assignment"]),form(v,`${path}/pair`,hidden("version",row.version)+current
    + select(v,"driver_id",["选择资料审核通过且车型匹配的司机", "Choose an approved driver with a matching class"],drivers,row.driver_id ?? "",["解除关联 / 暂无司机", "Unassign / no driver"])
    + submit(v,["保存关联", "Save assignment"])));
}
