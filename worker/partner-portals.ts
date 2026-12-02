import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { z, ZodError } from "zod";
import { readiness, resourceSchemas, type ResourceKind, type ResourceRow } from "../shared/operations";
import { digest, equalToken, token } from "./admin-auth";
import { activatePartner, partnerAuthAttempt, partnerEmail, partnerIdentity, partnerSessionSeconds, partnerToken, signInPartner, type PartnerKind } from "./partner-auth";
import type { DraftBindings } from "./drafts";
import type { OpsBody } from "./ops-context";
import { storeDocument } from "./ops-documents";
import { parseFields } from "./ops-fields";
import { pairVehicle, storeResource } from "./ops-resource-store";
import { checkVersion, getResource, guard, mutate, OpsError, publicError, reviewContext, revision } from "./ops-store";
import { badge, errors, form, h, hidden, label, link, pagination, panel, submit, t, table, type FormView } from "./ops-view";
import { canSubmitResource, documentPanel, memberTitle, pairingPanel, partnerCss, partnerFields, partnerPage, profileForm, resourceTitle, signInForm } from "./partner-view";

type PartnerEnv = { Bindings: DraftBindings; Variables: { v: FormView; body: OpsBody; rev: number; account: { id: string; email: string }; self: ResourceRow } };
type Portal = Context<PartnerEnv>;
const db = (c: Portal) => c.env.DB!;
const value = (c: Portal, name: string) => {
  const field = c.get("body")[name];
  return typeof field === "string" ? field : "";
};
const savedMessage = ["已保存。", "Saved."] as const;
const validName = z.string().trim().min(2).max(160);
const memberKinds = ["driver", "vehicle"] as const;

export function partnerPortal(kind: PartnerKind) {
  const routes = new Hono<PartnerEnv>();
  const root = `/${kind}`;
  const actor = (c: Portal) => ({ id: c.get("account").id, role: kind });
  const cookie = (c: Portal, type: "session" | "csrf" | "language") => {
    const secure = new URL(c.req.url).protocol === "https:";
    return { name: `${secure ? "__Secure-" : ""}moviloq-${kind}-${type}`, options: { path: root, secure, httpOnly: true, sameSite: "Strict" as const } };
  };
  const read = (c: Portal, type: "session" | "csrf" | "language") => getCookie(c, cookie(c,type).name);
  const write = (c: Portal, type: "session" | "csrf" | "language", data: string, maxAge: number) => {
    const { name, options } = cookie(c,type);
    setCookie(c,name,data,{ ...options,maxAge });
  };
  routes.use("*",secureHeaders({ referrerPolicy: "same-origin", xFrameOptions: "DENY", contentSecurityPolicy: {
    defaultSrc: ["'none'"], styleSrc: ["'self'"], formAction: ["'self'"], frameAncestors: ["'none'"], baseUri: ["'none'"],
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
    c.set("v",{ lang: read(c,"language") === "en" ? "en" : "zh", csrf });
    if (!c.env.DB) return c.text("Storage unavailable",503);
    if (c.req.method === "POST") {
      if (c.req.header("Origin") !== url.origin) throw new OpsError("INVALID_CSRF",403);
      const contentType = c.req.header("Content-Type") ?? "";
      if (!contentType.startsWith("application/x-www-form-urlencoded") && !contentType.startsWith("multipart/form-data")) throw new OpsError("INVALID_INPUT");
      const limiter = bodyLimit({maxSize: c.req.path.endsWith("/documents") ? 540000 : 16384});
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
    return c.redirect(root,303);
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
    return c.redirect(root,303);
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
    if (!account) return c.redirect(`${root}/login`,303);
    c.set("account",account);
    c.set("self",await getResource(db(c),account.id));
    return next();
  });

  async function scopedRecord(c: Portal, id?: string) {
    const self = c.get("self");
    if (!id || id === self.id) return self;
    if (kind !== "fleet") throw new OpsError("NOT_FOUND",404);
    const row = await db(c).prepare("SELECT * FROM ops_resources WHERE id=? AND fleet_id=? AND kind IN ('driver','vehicle')")
      .bind(id,self.id).first<ResourceRow>();
    if (!row) throw new OpsError("NOT_FOUND",404);
    return row;
  }
  function assertWritable(c: Portal, row?: ResourceRow) {
    if (row?.status === "suspended" || c.get("self").status === "suspended") throw new OpsError("INVALID_TRANSITION");
    if (row) checkVersion(row,value(c,"version"));
  }
  const recordPath = (c: Portal, row: ResourceRow) => row.id === c.get("self").id ? root : `${root}/records/${encodeURIComponent(row.id)}`;
  const section = (c: Portal, row: ResourceRow) => row.id === c.get("self").id ? "" : row.kind === "driver" ? "/drivers" : "/vehicles";
  async function details(c: Portal, id?: string) {
    const v = c.get("v");
    const row = await scopedRecord(c,id);
    const path = recordPath(c,row);
    const { documents, configs, peers } = await reviewContext(db(c),[row]);
    const writable = row.status !== "suspended" && c.get("self").status !== "suspended";
    const issues = readiness(row,documents,configs,peers).map(problem => {
      const [code,doc] = problem.split(":");
      if (!doc) return label(v,code);
      return `${label(v,doc)} · ${t(v,code === "document_expired" ? ["已过期","Expired"] : ["待提交或审核","Missing or awaiting approval"])}`;
    });
    const profile = writable ? profileForm(v,`${path}/save`,row.kind,row)
      : `<div class="pad"><p>${h(t(v,["该档案暂时停用。如需恢复，请联系平台。","This profile is suspended. Contact Moviloq to restore access."]))}</p></div>`;
    const submitReview = writable && canSubmitResource(row)
      ? form(v,`${path}/submit`,hidden("version",row.version)+submit(v,["提交平台审核","Submit for review"])) : "";
    const review = `<div class="readiness">${issues.length ? `<ul>${issues.map(text=>`<li>${h(text)}</li>`).join("")}</ul>`
      : `<p>${h(t(v,["资料已通过审核。","Your records have been approved."]))}</p>`}</div>`;
    const latest = documents.filter(doc=>doc.resource_id===row.id).sort((a,b)=>b.sequence-a.sequence)
      .filter((doc,index,all)=>all.findIndex(other=>other.document_type===doc.document_type)===index);
    let assignment = "";
    if (row.kind === "vehicle" && writable) {
      const drivers = (await db(c).prepare(`SELECT r.id,r.name FROM ops_resources r WHERE r.kind='driver' AND r.fleet_id=? AND r.status='approved'
        AND EXISTS (SELECT 1 FROM json_each(r.data_json,'$.vehicleClasses') WHERE value=?)
        AND NOT EXISTS (SELECT 1 FROM ops_resources v WHERE v.driver_id=r.id AND v.id<>?)
        ORDER BY r.name,r.id LIMIT 500`).bind(row.fleet_id,JSON.parse(row.data_json).vehicleClass,row.id).all<{id:string;name:string}>()).results;
      assignment = pairingPanel(v,path,row,drivers,peers.find(peer=>peer.id===row.driver_id)?.name);
    }
    if (kind === "driver") {
      const vehicle = await db(c).prepare("SELECT name,status FROM ops_resources WHERE kind='vehicle' AND driver_id=? AND fleet_id IS ?")
        .bind(row.id,row.fleet_id).first<{name:string;status:string}>();
      const fleet = peers.find(peer=>peer.id===row.fleet_id);
      const list = `<dl class="detail"><dt>${h(t(v,["所属车队","Fleet"]))}</dt><dd>${h(fleet?.name ?? t(v,["独立合作","Independent"]))}</dd>
        <dt>${h(t(v,["关联车辆","Assigned vehicle"]))}</dt><dd>${vehicle ? h(vehicle.name)+" "+badge(v,vehicle.status) : h(t(v,["暂无关联车辆","No assigned vehicle"]))}</dd></dl>`;
      assignment = panel(t(v,["合作关系","Membership and vehicle"]),list);
    }
    return c.html(partnerPage(v,kind,row.name,panel(t(v,resourceTitle[row.kind]),review+profile+submitReview,badge(v,row.status))
      + documentPanel(v,path,row,latest,writable) + assignment, {
      email:c.get("account").email, section:section(c,row), notice:c.req.query("saved")==="1" ? t(v,savedMessage) : undefined,
    }));
  }
  routes.get("/",c=>details(c));
  routes.get("/records/:id",c=>details(c,c.req.param("id")));
  if (kind === "fleet") {
    for (const type of memberKinds) {
      const path = type === "driver" ? "/drivers" : "/vehicles";
      routes.get(path,async c=>{
        const v = c.get("v");
        const page = z.coerce.number().int().min(1).max(10000).parse(c.req.query("page") || "1");
        const entries = await db(c).prepare("SELECT * FROM ops_resources WHERE kind=? AND fleet_id=? ORDER BY name,id LIMIT 26 OFFSET ?")
          .bind(type,c.get("self").id,(page-1)*25).all<ResourceRow>();
        const grid = table(v,[["名称","Name"],["审核状态","Review status"],["操作","Action"]],entries.results.slice(0,25).map(row=>[
          h(row.name),badge(v,row.status),link(recordPath(c,row),t(v,["查看详情","View details"])),
        ]));
        const add = type === "driver" ? ["新增司机","Add driver"] as const : ["新增车辆","Add vehicle"] as const;
        return c.html(partnerPage(v,kind,t(v,memberTitle[type]),panel(t(v,memberTitle[type]),grid+pagination(v,root+path,page,entries.results.length>25)),{
          email:c.get("account").email, section:path,
          action:c.get("self").status==="suspended" ? undefined : link(root+path+"/new",t(v,add),"button-link"),
        }));
      });
      routes.get(path+"/new",c=>{
        assertWritable(c);
        const v = c.get("v");
        const title=t(v,type === "driver" ? ["新增司机","Add driver"] : ["新增车辆","Add vehicle"]);
        return c.html(partnerPage(v,kind,title,panel(title,profileForm(v,root+path+"/new",type)),{email:c.get("account").email,section:path}));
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
    return c.redirect((row ? recordPath(c,row) : `${root}/records/${id}`)+"?saved=1",303);
  }

  for (const prefix of ["","/records/:id"]) {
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
      return c.redirect(recordPath(c,row)+"?saved=1",303);
    });
    routes.post(prefix+"/documents",async c=>{
      const row = await scopedRecord(c,c.req.param("id"));
      assertWritable(c,row);
      await storeDocument(db(c),c.get("rev"),actor(c),row,value(c,"document_type"),value(c,"expires_on"),c.get("body").file,"Uploaded from partner workspace");
      return c.redirect(recordPath(c,row)+"?saved=1",303);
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
    return c.redirect(recordPath(c,row)+"?saved=1",303);
  });

  routes.onError((error,c)=>{
    const duplicate = /UNIQUE constraint failed: ops_resources\./i.test(error.message);
    if (!(error instanceof OpsError || error instanceof ZodError || duplicate)) throw error;
    const v = c.get("v");
    const title = t(v,["操作未完成","Action incomplete"]);
    const code = error instanceof OpsError ? error.code : duplicate ? "DUPLICATE_RECORD" : "INVALID_INPUT";
    return c.html(partnerPage(v,kind,title,errors(v,publicError(code,v.lang==="zh"))+link(root,t(v,["返回工作台","Back to workspace"]),"button-link"),{
      email:c.get("account")?.email,
    }),error instanceof OpsError ? error.status : duplicate ? 409 : 422);
  });
  return routes;
}
