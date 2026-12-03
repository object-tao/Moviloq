import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { z, ZodError } from "zod";
import { readiness, resourceSchemas, type ResourceKind, type ResourceRow } from "../shared/operations";
import { digest, equalToken, token } from "./admin-auth";
import { activatePartner, partnerAuthAttempt, partnerEmail, partnerIdentity, partnerSessionSeconds, partnerToken, signInPartner } from "./partner-auth";
import type { PartnerKind } from "../shared/partner-domains";
import type { DraftBindings } from "./drafts";
import type { OpsBody } from "./ops-context";
import { storeDocument } from "./ops-documents";
import { parseFields } from "./ops-fields";
import { pairVehicle, storeResource } from "./ops-resource-store";
import { checkVersion, getResource, guard, mutate, OpsError, publicError, reviewContext, revision } from "./ops-store";
import { badge, errors, h, hidden, label, link, pagination, panel, t, table } from "./ops-view";
import { canSubmitResource, documentPanel, documentTitle, membershipTitle, memberTitle, pairingForm, partnerCss, partnerFields, partnerForm, partnerPage, profileDetails, profileForm, resourceTitle, signInForm, uploadForm, type PartnerView } from "./partner-view";
import { dialogLink, partnerDialogHash } from "./partner-dialog";
import { partnerOrderRoutes } from "./partner-orders";

export type PartnerEnv = { Bindings: DraftBindings; Variables: { v: PartnerView; body: OpsBody; rev: number; account: { id: string; email: string }; self: ResourceRow } };
type Portal = Context<PartnerEnv>;
const db = (c: Portal) => c.env.DB!;
const value = (c: Portal, name: string) => {
  const field = c.get("body")[name];
  return typeof field === "string" ? field : "";
};
const savedMessage = ["已保存。", "Saved."] as const;
const validName = z.string().trim().min(2).max(160);
const memberKinds = ["driver", "vehicle"] as const;
const wantsJson = (c: Portal) => c.req.header("Accept") === "application/json";
const formTasks = z.enum(["edit","upload","review","pair"]);

export function partnerPortal(kind: PartnerKind, root: "" | `/${PartnerKind}`) {
  const routes = new Hono<PartnerEnv>();
  const home = root || "/";
  const actor = (c: Portal) => ({ id: c.get("account").id, role: kind });
  const cookie = (c: Portal, type: "session" | "csrf" | "language") => {
    const secure = new URL(c.req.url).protocol === "https:";
    const prefix = secure ? (root ? "__Secure-" : "__Host-") : "";
    return { name: `${prefix}moviloq-${kind}-${type}`, options: { path: home, secure, httpOnly: true, sameSite: "Strict" as const } };
  };
  const read = (c: Portal, type: "session" | "csrf" | "language") => getCookie(c, cookie(c,type).name);
  const write = (c: Portal, type: "session" | "csrf" | "language", data: string, maxAge: number) => {
    const { name, options } = cookie(c,type);
    setCookie(c,name,data,{ ...options,maxAge });
  };
  routes.use("*",secureHeaders({ referrerPolicy: "same-origin", xFrameOptions: "DENY", contentSecurityPolicy: {
    defaultSrc: ["'none'"], styleSrc: ["'self'"], formAction: ["'self'"], frameAncestors: ["'none'"], baseUri: ["'none'"],
    scriptSrc: [`'${partnerDialogHash}'`], connectSrc: ["'self'"],
  } }));
  routes.get("/styles.css", c => {
    c.header("Cache-Control","public, max-age=3600");
    return c.body(partnerCss,200,{"Content-Type":"text/css; charset=utf-8"});
  });
  routes.use("*",async(c,next)=>{
    c.header("Cache-Control","no-store");
    c.header("Vary","Cookie");
    c.header("X-Robots-Tag","noindex, nofollow");
    const url = new URL(c.req.url);
    if (c.env.ENVIRONMENT === "production" && url.protocol !== "https:") return c.text("HTTPS required",403);
    const existing = read(c,"csrf");
    const csrf = existing && partnerToken.test(existing) ? existing : token();
    if (c.req.method === "GET" && csrf !== existing) write(c,"csrf",csrf,86400);
    c.set("v",{ lang: read(c,"language") === "en" ? "en" : "zh", csrf, root });
    if (!c.env.DB) return c.text("Storage unavailable",503);
    if (c.req.method === "POST") {
      if (c.req.header("Origin") !== url.origin) throw new OpsError("INVALID_CSRF",403);
      const contentType = c.req.header("Content-Type") ?? "";
      if (!contentType.startsWith("application/x-www-form-urlencoded") && !contentType.startsWith("multipart/form-data")) throw new OpsError("INVALID_INPUT");
      const limiter = bodyLimit({
        maxSize: /\/(documents|actions\/sign)$/.test(c.req.path) ? 540000 : 16384,
        onError: () => { throw new OpsError("DOCUMENT_INVALID",413); },
      });
      return limiter(c, async () => {
        c.set("body",await c.req.parseBody({all:true}));
        if (!equalToken(value(c,"csrf"),existing)) throw new OpsError("INVALID_CSRF",403);
        await next();
      });
    }
    return next();
  });

  routes.get("/language/:lang",c=>{
    const language = z.enum(["en","zh"]).parse(c.req.param("lang"));
    write(c,"language",language,365*86400);
    return c.redirect(home,303);
  });
  routes.get("/activate",c=>c.html(signInForm(c.get("v"),kind,true)));
  routes.get("/login",c=>c.html(signInForm(c.get("v"),kind,false,undefined,c.req.query("activated")==="1"
    ? t(c.get("v"),["账号已激活，请使用新密码登录。","Account activated. Sign in with your password."]) : undefined)));
  async function authenticate(c: Portal, activation: boolean) {
    const v = c.get("v");
    const email = partnerEmail.safeParse(value(c,"email"));
    const password = value(c,"password");
    const incorrect = activation
      ? t(v,["无法激活。请核对邮箱、激活码有效期和密码长度。","Activation failed. Check your email, code expiry and password length."])
      : t(v,["邮箱或密码有误，或账号尚未激活。","Incorrect email or password, or the account is inactive."]);
    if (!email.success || password.length < 1 || password.length > 512) return c.html(signInForm(v,kind,activation,incorrect),401);
    if (!await partnerAuthAttempt(db(c),kind,c.req.header("CF-Connecting-IP") ?? "local",email.data)) {
      c.header("Retry-After","900");
      return c.html(signInForm(v,kind,activation,t(v,["尝试次数太多，请 15 分钟后重试。","Too many attempts. Try again in 15 minutes."])),429);
    }
    if (activation) {
      return await activatePartner(db(c),kind,email.data,value(c,"code").trim().toLowerCase(),password)
        ? c.redirect(`${root}/login?activated=1`,303) : c.html(signInForm(v,kind,true,incorrect),401);
    }
    const session = await signInPartner(db(c),kind,email.data,password);
    if (!session) return c.html(signInForm(v,kind,false,incorrect),401);
    write(c,"session",session,partnerSessionSeconds);
    write(c,"csrf",token(),86400);
    return c.redirect(home,303);
  }
  routes.post("/activate",c=>authenticate(c,true));
  routes.post("/login",c=>authenticate(c,false));
  routes.post("/logout",async c=>{
    const session=read(c,"session");
    if (session && partnerToken.test(session)) await db(c).prepare(`DELETE FROM partner_sessions WHERE token_hash=?
      AND resource_id IN (SELECT resource_id FROM partner_accounts WHERE kind=?)`).bind(digest(session),kind).run();
    write(c,"session","",0);
    return c.redirect(`${root}/login`,303);
  });

  routes.use("*",async(c,next)=>{
    if (c.req.method === "POST") c.set("rev",await revision(db(c)));
    const account = await partnerIdentity(db(c),kind,read(c,"session"));
    if (!account) return wantsJson(c) ? c.json({ error:"AUTHENTICATION_REQUIRED",
      message:t(c.get("v"),["登录已过期。请重新登录后继续。","Sign-in expired. Sign in again to continue."]) },401) : c.redirect(`${root}/login`,303);
    c.set("account",account);
    const self=await getResource(db(c),account.id);
    c.set("self",self);
    c.set("v",{...c.get("v"),fleetMember:kind==="driver" && !!self.fleet_id});
    return next();
  });
  routes.route("/",partnerOrderRoutes(kind,root));

  async function scopedRecord(c: Portal, id?: string) {
    const self = c.get("self");
    if (!id || id === self.id) return self;
    if (kind !== "fleet") throw new OpsError("NOT_FOUND",404);
    const row = await db(c).prepare("SELECT * FROM ops_resources WHERE id=? AND fleet_id=? AND kind IN ('driver','vehicle')")
      .bind(id,self.id).first<ResourceRow>();
    if (!row) throw new OpsError("NOT_FOUND",404);
    return row;
  }
  const writable = (c: Portal, row?: ResourceRow) => row?.status !== "suspended" && c.get("self").status !== "suspended";
  function assertWritable(c: Portal, row?: ResourceRow) {
    if (!writable(c,row)) throw new OpsError("INVALID_TRANSITION");
    if (row && c.req.method === "POST") checkVersion(row,value(c,"version"));
  }
  const recordPath = (c: Portal, row: ResourceRow) => row.id === c.get("self").id ? root : `${root}/records/${encodeURIComponent(row.id)}`;
  const section = (c: Portal, row: ResourceRow) => row.id === c.get("self").id ? "" : row.kind === "driver" ? "/drivers" : "/vehicles";
  const documentsPath = (path: string) => path === root ? root+"/documents" : path;
  const saved = (c: Portal, path: string) => wantsJson(c) ? c.json({saved:true}) : c.redirect((path || home)+"?saved=1",303);
  const notice = (c: Portal) => c.req.query("saved")==="1" ? t(c.get("v"),savedMessage) : undefined;
  function showForm(c: Portal, title: string, body: string, active: string, back: string) {
    if (wantsJson(c)) return c.json({title,form:body});
    const v = c.get("v");
    const returnLink = link(back || home,t(v,["← 返回","← Back"]),"partner-back");
    return c.html(partnerPage(v,kind,title,returnLink+`<section class="panel partner-form-page">${body}</section>`,{
      email:c.get("account").email,section:active,
    }));
  }
  async function driverOptions(c: Portal, row: ResourceRow) {
    return (await db(c).prepare(`SELECT r.id,r.name FROM ops_resources r WHERE r.kind='driver' AND r.fleet_id=? AND r.status='approved'
      AND EXISTS (SELECT 1 FROM json_each(r.data_json,'$.vehicleClasses') WHERE value=?)
      AND NOT EXISTS (SELECT 1 FROM ops_resources v WHERE v.driver_id=r.id AND v.id<>?)
      ORDER BY r.name,r.id LIMIT 500`).bind(row.fleet_id,JSON.parse(row.data_json).vehicleClass,row.id).all<{id:string;name:string}>()).results;
  }

  async function reviewPanels(c: Portal, row: ResourceRow, path: string) {
    const v = c.get("v");
    const { documents, configs, peers } = await reviewContext(db(c),[row]);
    const issues = readiness(row,documents,configs,peers).map(problem => {
      const [code,doc] = problem.split(":");
      if (!doc) return label(v,code);
      return `${label(v,doc)} · ${t(v,code === "document_expired" ? ["已过期","Expired"] : ["待提交或审核","Missing or awaiting approval"])}`;
    });
    const submitReview = writable(c,row) && canSubmitResource(row)
      ? dialogLink(v,`${path}/forms/review`,["提交平台审核","Submit for review"],"button-link") : "";
    const review = `<div class="readiness">${issues.length ? `<ul>${issues.map(text=>`<li>${h(text)}</li>`).join("")}</ul>`
      : `<p>${h(t(v,["资料已通过审核。","Your records have been approved."]))}</p>`}</div>`;
    const latest = documents.filter(doc=>doc.resource_id===row.id).sort((a,b)=>b.sequence-a.sequence)
      .filter((doc,index,all)=>all.findIndex(other=>other.document_type===doc.document_type)===index);
    return panel(t(v,["审核状态","Review status"]),review,
      `<div class="partner-actions">${badge(v,row.status)}${submitReview}</div>`)
      + documentPanel(v,path,latest,writable(c,row));
  }

  async function details(c: Portal, id?: string) {
    const v = c.get("v");
    const row = await scopedRecord(c,id);
    const path = recordPath(c,row);
    const active = section(c,row);
    const edit = writable(c,row) ? dialogLink(v,path+"/forms/edit",["编辑资料","Edit profile"],"button-link") : "";
    const back = active ? link(root+active,t(v,["← 返回列表","← Back to list"]),"partner-back") : "";
    let content = back+panel(t(v,resourceTitle[row.kind]),profileDetails(v,row),badge(v,row.status));
    if (row.kind === "vehicle") {
      const driver = row.driver_id ? await db(c).prepare("SELECT name FROM ops_resources WHERE id=? AND kind='driver' AND fleet_id=?")
        .bind(row.driver_id,row.fleet_id).first<{name:string}>() : null;
      const pairing = writable(c,row)
        ? dialogLink(v,path+"/forms/pair",["编辑关联","Edit assignment"],"button-link") : "";
      content += panel(t(v,["关联司机","Assigned driver"]),`<div class="pad">${h(driver?.name ?? t(v,["暂无关联司机","No assigned driver"]))}</div>`,pairing);
    }
    if (active) content += await reviewPanels(c,row,path);
    return c.html(partnerPage(v,kind,row.name,content,{
      email:c.get("account").email,section:active,action:edit,notice:notice(c),
    }));
  }
  routes.get("/",c=>details(c));
  routes.get("/records/:id",c=>details(c,c.req.param("id")));
  routes.get("/documents",async c=>{
    const v = c.get("v");
    const row = c.get("self");
    return c.html(partnerPage(v,kind,t(v,documentTitle),await reviewPanels(c,row,root),{
      email:c.get("account").email,section:"/documents",notice:notice(c),
    }));
  });
  if (kind === "driver") routes.get("/membership",async c=>{
    const v = c.get("v");
    const row = c.get("self");
    const [vehicle,fleet] = await Promise.all([
      db(c).prepare("SELECT name,status FROM ops_resources WHERE kind='vehicle' AND driver_id=? AND fleet_id IS ?")
        .bind(row.id,row.fleet_id).first<{name:string;status:string}>(),
      row.fleet_id ? db(c).prepare("SELECT name FROM ops_resources WHERE kind='fleet' AND id=?").bind(row.fleet_id).first<{name:string}>() : null,
    ]);
    const list = `<dl class="detail"><dt>${h(t(v,["所属车队","Fleet"]))}</dt><dd>${h(fleet?.name ?? t(v,["独立合作","Independent"]))}</dd>
      <dt>${h(t(v,["关联车辆","Assigned vehicle"]))}</dt><dd>${vehicle ? h(vehicle.name)+" "+badge(v,vehicle.status) : h(t(v,["暂无关联车辆","No assigned vehicle"]))}</dd></dl>`;
    return c.html(partnerPage(v,kind,t(v,membershipTitle),`<section class="panel">${list}</section>`,{
      email:c.get("account").email,section:"/membership",
    }));
  });
  if (kind === "fleet") {
    for (const type of memberKinds) {
      const path = type === "driver" ? "/drivers" : "/vehicles";
      routes.get(path,async c=>{
        const v = c.get("v");
        const page = z.coerce.number().int().min(1).max(10000).parse(c.req.query("page") || "1");
        const entries = await db(c).prepare("SELECT * FROM ops_resources WHERE kind=? AND fleet_id=? ORDER BY created_at DESC,id LIMIT 26 OFFSET ?")
          .bind(type,c.get("self").id,(page-1)*25).all<ResourceRow>();
        const grid = table(v,[["名称","Name"],["审核状态","Review status"],["操作","Actions"]],entries.results.slice(0,25).map(row=>{
          const record = recordPath(c,row);
          const view = link(record,t(v,["查看详情","View details"]));
          const edit = writable(c,row) ? dialogLink(v,record+"/forms/edit",["编辑","Edit"]) : "";
          return [h(row.name),badge(v,row.status),`<div class="partner-row-actions">${view}${edit}</div>`];
        }));
        const add = type === "driver" ? ["新增司机","Add driver"] as const : ["新增车辆","Add vehicle"] as const;
        return c.html(partnerPage(v,kind,t(v,memberTitle[type]),`<section class="panel">${grid+pagination(v,root+path,page,entries.results.length>25)}</section>`,{
          email:c.get("account").email,section:path,notice:notice(c),
          action:writable(c) ? dialogLink(v,root+path+"/new",add,"button-link") : "",
        }));
      });
      routes.get(path+"/new",c=>{
        assertWritable(c);
        const v = c.get("v");
        const title=t(v,type === "driver" ? ["新增司机","Add driver"] : ["新增车辆","Add vehicle"]);
        return showForm(c,title,profileForm(v,root+path+"/new",type),path,root+path);
      });
      routes.post(path+"/new",c=>save(c,type));
    }
  }

  async function save(c: Portal, resourceKind: ResourceKind, row?: ResourceRow) {
    assertWritable(c,row);
    const existing = row ? JSON.parse(row.data_json) : null;
    if (!row && value(c,"consent")!=="on") throw new OpsError("INVALID_INPUT");
    const input = resourceSchemas[resourceKind].parse({
      ...parseFields(partnerFields(resourceKind),c.get("body")),
      authorized: existing ? existing.authorized : true,
      source: existing?.source ?? "Fleet representative confirmed authorization in Moviloq",
      notes: existing?.notes ?? "",
    });
    const id = await storeResource(db(c),c.get("rev"),actor(c),{
      kind:resourceKind, name:validName.parse(value(c,"name")), fleetId:row ? row.fleet_id : c.get("self").id, input,
      why:"Updated from partner workspace", row,
    });
    return saved(c,row ? recordPath(c,row) : `${root}/records/${id}`);
  }

  for (const prefix of ["","/records/:id"]) {
    routes.get(prefix+"/forms/:task",async c=>{
      const row = await scopedRecord(c,c.req.param("id"));
      assertWritable(c,row);
      const v = c.get("v");
      const path = recordPath(c,row);
      const active = section(c,row);
      const task = formTasks.parse(c.req.param("task"));
      if (task === "edit") return showForm(c,t(v,["编辑资料","Edit profile"]),profileForm(v,path+"/save",row.kind,row),active,path);
      if (task === "pair") {
        if (row.kind !== "vehicle") throw new OpsError("NOT_FOUND",404);
        return showForm(c,t(v,["编辑司机与车辆关联","Edit driver assignment"]),pairingForm(v,path,row,await driverOptions(c,row)),active,path);
      }
      const back = documentsPath(path);
      const docSection = active || "/documents";
      if (task === "upload") return showForm(c,t(v,["上传资料","Upload document"]),uploadForm(v,path,row),docSection,back);
      if (!canSubmitResource(row)) throw new OpsError("INVALID_TRANSITION");
      const confirmation = partnerForm(v,path+"/submit",hidden("version",row.version)
        + `<p>${h(t(v,["确认将当前资料提交给平台审核？","Submit the current details to Moviloq for review?"]))}</p>`,
        ["确认提交","Confirm submission"]);
      return showForm(c,t(v,["提交平台审核","Submit for review"]),confirmation,docSection,back);
    });
    routes.post(prefix+"/save",async c=>{
      const row = await scopedRecord(c,c.req.param("id"));
      return save(c,row.kind,row);
    });
    routes.post(prefix+"/submit",async c=>{
      const row = await scopedRecord(c,c.req.param("id"));
      assertWritable(c,row);
      if (!canSubmitResource(row)) throw new OpsError("INVALID_TRANSITION");
      if (!JSON.parse(row.data_json).authorized) throw new OpsError("REVIEW_NOT_READY");
      await mutate(db(c),c.get("rev"),actor(c),{action:"resource.submit",type:row.kind,id:row.id,reason:"Submitted from partner workspace",
        before:{status:row.status,version:row.version},after:{status:"submitted",version:row.version+1}},[
        {sql:`UPDATE ops_resources SET status='submitted',version=version+1,updated_at=? WHERE id=? AND ${guard}`,values:[new Date().toISOString(),row.id]},
      ]);
      return saved(c,documentsPath(recordPath(c,row)));
    });
    routes.post(prefix+"/documents",async c=>{
      const row = await scopedRecord(c,c.req.param("id"));
      assertWritable(c,row);
      await storeDocument(db(c),c.get("rev"),actor(c),row,value(c,"document_type"),value(c,"expires_on"),c.get("body").file,"Uploaded from partner workspace");
      return saved(c,documentsPath(recordPath(c,row)));
    });
    routes.get(prefix+"/documents/:documentId",async c=>{
      const row = await scopedRecord(c,c.req.param("id"));
      const doc = await db(c).prepare("SELECT content,mime_type FROM ops_documents WHERE id=? AND resource_id=?")
        .bind(c.req.param("documentId"),row.id).first<{content:ArrayBuffer|number[];mime_type:string}>();
      if (!doc) throw new OpsError("NOT_FOUND",404);
      const extension = {"application/pdf":"pdf","image/png":"png","image/jpeg":"jpg"}[doc.mime_type] ?? "bin";
      await db(c).prepare(`INSERT INTO ops_events (id,actor_id,actor_role,action,resource_type,resource_id,reason,created_at)
        VALUES (?,?,?,'document.viewed','document',?,'Partner document download',?)`)
        .bind(crypto.randomUUID(),actor(c).id,kind,row.id,new Date().toISOString()).run();
      return c.body(new Uint8Array(doc.content).buffer,200,{"Content-Type":doc.mime_type,"Content-Disposition":`attachment; filename="document.${extension}"`});
    });
  }
  if (kind === "fleet") routes.post("/records/:id/pair",async c=>{
    const row = await scopedRecord(c,c.req.param("id"));
    assertWritable(c,row);
    const driverId = value(c,"driver_id") || null;
    if (driverId && (await scopedRecord(c,driverId)).kind !== "driver") throw new OpsError("NOT_FOUND",404);
    await pairVehicle(db(c),c.get("rev"),actor(c),row,driverId,"Updated from partner workspace");
    return saved(c,recordPath(c,row));
  });

  routes.onError((error,c)=>{
    const duplicate = /UNIQUE constraint failed: ops_resources\./i.test(error.message);
    if (!(error instanceof OpsError || error instanceof ZodError || duplicate)) throw error;
    const v = c.get("v");
    const code = error instanceof OpsError ? error.code : duplicate ? "DUPLICATE_RECORD" : "INVALID_INPUT";
    const status = error instanceof OpsError ? error.status : duplicate ? 409 : 422;
    const message = publicError(code,v.lang==="zh");
    if (wantsJson(c)) return c.json({error:code,message},status);
    const title = t(v,["操作未完成","Action incomplete"]);
    return c.html(partnerPage(v,kind,title,errors(v,message)+link(home,t(v,["返回工作台","Back to workspace"]),"button-link"),{
      email:c.get("account")?.email,
    }),status);
  });
  return routes;
}
