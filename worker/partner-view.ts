import { documentTypes, type ResourceKind, type ResourceRow, type DocumentRow } from "../shared/operations";
import { resourceFields, type Field, type Label } from "./ops-fields";
import { badge, field, fields, form, h, hidden, label, link, opsCss, panel, select, submit, t, table, type FormView } from "./ops-view";
import type { PartnerKind } from "../shared/partner-domains";
import { dialogLink, partnerDialog } from "./partner-dialog";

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
export const documentTitle = ["证件与审核", "Documents and review"] as const;
export const membershipTitle = ["合作关系", "Membership and vehicle"] as const;
export const partnerFields = (kind: ResourceKind) => resourceFields[kind].filter(item => !["source", "notes", "authorized"].includes(item.key));
export const canSubmitResource = (row: ResourceRow) => ["draft", "needs_info", "rejected"].includes(row.status);

export const partnerCss = opsCss + `
  .partner .topbar{padding:16px clamp(16px,3vw,36px)}
  .partner .brand{display:inline-flex;align-items:center;gap:11px;padding:0;color:#183d35;font-size:22px;white-space:nowrap}
  .partner .brand .mark{display:grid;place-items:center;background:#235745;color:white;border:0;width:31px;height:31px;border-radius:8px}
  .partner .topbar form{margin:0}
  .partner .account{flex-wrap:wrap;min-width:0}
  .partner .account span{overflow-wrap:anywhere}
  .partner .account button{border:1px solid #a5b6a7;border-radius:6px;background:transparent;padding:7px 10px;font:inherit;color:#183d35;cursor:pointer}
  .partner.anonymous main{width:min(560px,100%)}
  .partner main{width:min(1180px,100%);margin:auto}
  .partner-layout{min-height:100vh;display:grid;grid-template-columns:228px minmax(0,1fr);align-items:start}
  .partner-sidebar{position:sticky;top:0;align-self:start;min-height:100vh;max-height:100dvh;overflow-y:auto;background:#163a33;color:#e9f3ed;padding:24px 16px}
  .partner .partner-sidebar .brand{color:#fff;padding:0 8px}
  .partner .partner-sidebar .brand .mark{background:#e6eee4;color:#183d35}
  .partner-sidebar h2{padding:0 8px;font-size:12px;color:#c9dcd1;margin:22px 0 10px}
  .partner-nav{display:grid;gap:4px}
  .partner-nav a{font-size:14px;padding:11px 12px;border-radius:8px;border:1px solid transparent;overflow-wrap:anywhere}
  .partner-nav a:hover{background:#234c41}
  .partner-nav a[aria-current=page]{background:#2a5649;border-color:#578071;color:#fff;font-weight:700}
  .partner-content{min-width:0}
  .partner .dashboard-topbar{justify-content:flex-end}
  .partner .page-heading{gap:16px;padding-bottom:16px;margin-bottom:8px}
  .partner .page-heading h1{overflow-wrap:anywhere}
  .partner .page-heading p{margin-bottom:0}
  .partner .table-scroll a,.partner .pad a:not(.button-link){text-decoration:underline;text-underline-offset:3px}
  .partner-row-actions,.partner-actions{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
  .partner .partner-row-actions{row-gap:7px}
  .partner-back{display:inline-block;margin-bottom:14px;text-decoration:underline;text-underline-offset:3px}
  .partner .panel h2{font-size:16px}
  .partner .panel .note{color:#4d6357}
  .partner .badge{white-space:nowrap}
  .partner-dialog{width:min(700px,calc(100% - 28px));max-height:calc(100dvh - 28px);overflow:auto;overscroll-behavior:contain;padding:0;border:1px solid #d9e6dc;border-radius:14px;background:#fff;color:#183d35;box-shadow:0 20px 55px #173b375c}
  .partner-dialog::backdrop{background:#102c26aa}
  .partner-dialog header{position:sticky;top:0;z-index:1;display:flex;gap:14px;justify-content:space-between;align-items:center;padding:18px 22px;background:#fff;border-bottom:1px solid #e1ebe3}
  .partner-dialog header h2{margin:0;font-size:20px;overflow-wrap:anywhere}
  .partner-dialog [data-dialog-close]{min-height:40px;flex-shrink:0;padding:0 12px;border:1px solid #aabdaf;border-radius:7px;background:#fff;color:#183d35;cursor:pointer}
  .partner-dialog [role=alert]{margin:14px 22px 0;overflow-wrap:anywhere}
  .partner-dialog [data-dialog-content]:not(:has(form)){padding:20px 22px}
  .partner-form-fields{padding:20px 22px}
  .partner-form-fields>.form-grid+.check{margin-top:16px}
  .partner-form-page>.ops-form{padding:0}
  .partner-form-footer{padding:12px 22px;border-top:1px solid #e1ebe3;background:#fff;text-align:right}
  .partner-dialog .partner-form-footer{position:sticky;bottom:0}
  @media(max-width:900px){.partner-layout{grid-template-columns:184px minmax(0,1fr)}}
  @media(max-width:720px){
    .partner-layout{display:block}
    .partner-sidebar{position:static;min-height:0;max-height:none;padding:14px 16px;overflow:visible}
    .partner-sidebar h2{margin:12px 0 5px}
    .partner-nav{grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
    .partner-nav a{padding:9px 10px;font-size:12px}
    .partner .dashboard-topbar{padding:10px 16px;justify-content:flex-start}
    .partner .account{row-gap:6px}
    .partner-dialog header,.partner-dialog [data-dialog-content]:not(:has(form)),.partner-form-fields,.partner-form-footer{padding:14px}
    .partner-dialog [role=alert]{margin:12px 14px 0}
  }
`;

export type PartnerView = FormView & { root: string; fleetMember?: boolean };

export function partnerPage(v: PartnerView, kind: PartnerKind, title: string, content: string, options: {
  email?: string; section?: string; action?: string; notice?: string; description?: string;
} = {}) {
  const {root} = v;
  const language = v.lang === "zh" ? "en" : "zh";
  const navItems: [string, Label][] = [["", resourceTitle[kind]], ["/documents", documentTitle]];
  if (kind === "fleet") navItems.push(["/drivers", memberTitle.driver], ["/vehicles", memberTitle.vehicle]);
  else navItems.push(["/membership", membershipTitle]);
  if(!v.fleetMember) navItems.push(["/order-pool",["可接订单","Available orders"]]);
  navItems.push(["/orders",v.fleetMember ? ["我的任务","My assignments"] : ["我的订单","My orders"]]);
  const brand = `<a class="brand" href="${root || "/"}"><span class="mark" aria-hidden="true">M</span>Moviloq</a>`;
  const nav = `<aside class="partner-sidebar">${brand}<h2 id="workspace-navigation">${h(t(v,partnerTitle[kind]))}</h2>
    <nav class="partner-nav" aria-labelledby="workspace-navigation">${navItems.map(([path, name]) =>
      `<a href="${root+path || "/"}"${options.section === path ? ' aria-current="page"' : ""}>${h(t(v,name))}</a>`).join("")}</nav></aside>`;
  const account = link(root ? "/partners" : "https://moviloq.com/partners",t(v,["合作入口","Partner access"]))
    + link(`${root}/language/${language}`,language === "en" ? "English" : "中文");
  const session = options.email ? `<span>${h(options.email)}</span>` + form(v,`${root}/logout`,`<button type="submit">${h(t(v,["退出登录","Sign out"]))}</button>`) : "";
  const notice = options.notice ? `<div class="notice success" role="status">${h(options.notice)}</div>` : "";
  const main = `<main><div class="page-heading"><div><h1>${h(title)}</h1>${options.description ? `<p>${h(options.description)}</p>` : ""}</div>
    ${options.action ?? ""}</div>${notice}${content}</main>`;
  const layout = options.email
    ? `<div class="partner-layout">${nav}<div class="partner-content"><header class="topbar dashboard-topbar"><div class="account">${account}${session}</div></header>${main}</div></div>${partnerDialog(v)}`
    : `<header class="topbar">${brand}<div class="account">${account}</div></header>${main}`;
  return `<!doctype html><html lang="${v.lang === "zh" ? "zh-CN" : "en"}"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>${h(title)} · Moviloq</title><link rel="stylesheet" href="${root}/styles.css?v=workspace">
    </head><body class="partner${options.email ? "" : " anonymous"}">${layout}</body></html>`;
}

export function signInForm(v: PartnerView, kind: PartnerKind, activation: boolean, error?: string, notice?: string) {
  const path = v.root;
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
  return partnerForm(v,path,(row ? hidden("version",row.version) : "")+fields(v,[name,...partnerFields(kind)],{...data,name:row?.name})+consent,["保存","Save"]);
}

export function partnerForm(v: FormView, path: string, body: string, caption: Label, multipart = false) {
  return form(v,path,`<div class="partner-form-fields">${body}</div><footer class="partner-form-footer">${submit(v,caption)}</footer>`,multipart);
}

export function profileDetails(v: FormView, row: ResourceRow) {
  const data: Record<string, unknown> = JSON.parse(row.data_json);
  return `<dl class="detail">${partnerFields(row.kind).map(definition=>{
    const value = data[definition.key];
    const text = Array.isArray(value) ? value.map(key=>label(v,String(key))).join(", ")
      : definition.type === "select" && value ? label(v,String(value)) : value;
    return `<dt>${h(t(v,definition.label))}</dt><dd>${h(text || "—")}</dd>`;
  }).join("")}</dl>`;
}

export function documentPanel(v: FormView, path: string, documents: DocumentRow[], writable: boolean) {
  const rows = documents.map(doc => [
    h(label(v,doc.document_type)), badge(v,doc.status), h(doc.expires_on),
    link(`${path}/documents/${encodeURIComponent(doc.id)}`,doc.filename),
  ]);
  const upload = writable ? dialogLink(v,`${path}/forms/upload`,["上传资料", "Upload document"],"button-link") : "";
  return panel(t(v,["证件与附件", "Documents"]),table(v,[
    ["类型", "Type"], ["审核状态", "Status"], ["有效期至", "Valid until"], ["附件", "File"],
  ],rows),upload);
}

export function uploadForm(v: FormView, path: string, row: ResourceRow) {
  return partnerForm(v,`${path}/documents`,hidden("version",row.version)
    + field(v,{ key:"document_type", label:["资料类型", "Document type"], type:"select", options:documentTypes })
    + `<label class="field">${h(t(v,["有效期至（日期）", "Valid until (date)"]))}<input name="expires_on" type="date" required></label>
      <label class="field">${h(t(v,["附件（PDF、PNG、JPEG，最大 512 KiB）", "Attachment (PDF, PNG or JPEG, up to 512 KiB)"]))}
      <input name="file" type="file" accept="application/pdf,image/png,image/jpeg" required></label>`,
    ["上传资料", "Upload document"],true);
}

export function pairingForm(v: FormView, path: string, row: ResourceRow, drivers: {id:string;name:string}[]) {
  return partnerForm(v,`${path}/pair`,hidden("version",row.version)
    + select(v,"driver_id",["选择资料审核通过且车型匹配的司机", "Choose an approved driver with a matching class"],drivers,row.driver_id ?? "",["解除关联 / 暂无司机", "Unassign / no driver"]),
    ["保存关联", "Save assignment"]);
}
