// @vitest-environment node
import { beforeEach, afterEach, describe, expect, it } from "vitest";
import { createAdminApp, type AdminBindings } from "./admin";
import { digest } from "./admin-auth";
import { dummyPasswordHash, verifyPassword } from "./admin-password";
import { testDatabase } from "./admin-test-db";
import { defaultPricing, readiness, type ResourceRow, type Role } from "../shared/operations";
import { reviewContext, mutate, revision, guard } from "./ops-store";
import { configuredVehicles, publishedConfigs, quoteWithConfig } from "./public-config";
import { app as publicApp } from "./index";
import { fetchPartner } from "./partner";
import { partnerOrigins, type PartnerKind } from "../shared/partner-domains";
import { blankBooking } from "../shared/booking";
import { resourceDialogHash } from "./ops-resource-dialog";
import { resourceReviewHash } from "./ops-review-dialog";
import { expireOrderAssignments, type OrderRow } from "./transport-order-store";

const origin="https://admin.moviloq.com";
const app=createAdminApp();
let auth:ReturnType<typeof testDatabase>;let ops:ReturnType<typeof testDatabase>;let env:AdminBindings;let jar:Map<string,string>;
beforeEach(()=>{
  auth=testDatabase();ops=testDatabase("migrations");jar=new Map();env={ENVIRONMENT:"production",ADMIN_HOSTNAME:"admin.moviloq.com",ADMIN_AUTH_SECRET:"b".repeat(64),ADMIN_DB:auth.db,OPS_DB:ops.db};
  for(const role of ["owner","operations","reviewer"] as const)auth.sqlite.prepare("INSERT INTO admin_users(id,username,email_sha256,password_hash,role,created_at,updated_at) VALUES(?,?,?,?,?,1,1)").run(role,`${role}@example.test`,digest(`${role}@example.test`),dummyPasswordHash,role);
  signIn("owner");
});
afterEach(()=>{auth.sqlite.close();ops.sqlite.close();});
function signIn(role:Role){const raw=crypto.randomUUID().replaceAll("-","").repeat(2);const at=Math.floor(Date.now()/1000);auth.sqlite.prepare("INSERT INTO admin_sessions(token_hash,user_id,credential_version,created_at,last_seen_at,expires_at) VALUES(?,?,1,?,?,?)").run(digest(raw),role,at,at,at+3600);jar.set("__Host-moviloq-admin-session",raw);}
async function request(path:string,init:RequestInit={}){const headers=new Headers(init.headers);headers.set("Cookie",[...jar].map(([key,val])=>`${key}=${val}`).join("; "));const res=await app.fetch(new Request(origin+path,{...init,headers}),env);for(const item of res.headers.getSetCookie()){const pair=item.split(";")[0];const i=pair.indexOf("=");jar.set(pair.slice(0,i),pair.slice(i+1));}return res;}
async function csrf(){await request("/");return jar.get("__Host-moviloq-admin-csrf")!;}
async function post(path:string,data:Record<string,string|string[]>={},source=origin,accept=""){const body=new URLSearchParams({csrf:await csrf()});for(const[key,vals]of Object.entries(data))for(const val of Array.isArray(vals)?vals:[vals])body.append(key,val);return request(path,{method:"POST",headers:{Origin:source,"Content-Type":"application/x-www-form-urlencoded",...(accept?{Accept:accept}:{})},body});}
async function success(res:Response){expect(res.status,await res.clone().text()).toBe(303);return res.headers.get("location")!;}
const common={source:"Synthetic authorized test fixture",authorized:"on",reason:"Synthetic preparation test"};
async function create(kind="fleet",extra:Record<string,string|string[]>={}){const data:Record<string,string|string[]>=kind==="fleet"?{legalName:"Example Test GmbH"}:kind==="driver"?{vehicleClasses:["transporter"]}:{vehicleClass:"transporter",registration:crypto.randomUUID().slice(0,8),country:"DE",capacityKg:"1000",lengthCm:"320",widthCm:"140",heightCm:"180"};const location=await success(await post(`/ops/resources/${kind}/create`,{...common,name:`Test ${kind}`,...data,...extra}));return location.split("/")[3].split("?")[0];}
function row(id:string){return ops.sqlite.prepare("SELECT * FROM ops_resources WHERE id=?").get(id) as ResourceRow;}
function version(id:string){return String(row(id).version);}
async function policy(scope:string){const location=await success(await post("/ops/configs/create",{kind:"requirements",scope,title:`Policy ${scope}`,requiredDocuments:["other"],locallyConfirmed:"on",reason:"Locally confirmed synthetic checklist"}));const id=location.split("/")[3].split("?")[0];await success(await post(`/ops/config/${id}/publish`,{version:"1",reason:"Publish synthetic checklist"}));return id;}
async function upload(id:string,contents:Uint8Array=new TextEncoder().encode("%PDF-1.4\nsynthetic fixture\n%%EOF"),mime="application/pdf",filename="sample.pdf"){const body=new FormData();body.set("csrf",await csrf());body.set("version",version(id));body.set("document_type","other");body.set("expires_on","2099-01-01");body.set("reason","Authorized synthetic upload");body.set("file",new File([contents.buffer as ArrayBuffer],filename,{type:mime}));return request(`/ops/resource/${id}/document`,{method:"POST",headers:{Origin:origin},body});}
function lastDoc(id:string){return ops.sqlite.prepare("SELECT id,version FROM ops_documents WHERE resource_id=? ORDER BY sequence DESC LIMIT 1").get(id) as {id:string;version:number};}
async function approve(id:string){await success(await upload(id));const doc=lastDoc(id);await success(await post(`/ops/document/${doc.id}/review`,{version:String(doc.version),action:"approved",reason:"Valid synthetic evidence"}));if(row(id).status!=="submitted")await success(await post(`/ops/resource/${id}/status`,{version:version(id),action:"submit",reason:"Ready for review"}));await success(await post(`/ops/resource/${id}/status`,{version:version(id),action:"approve",reason:"All synthetic checks passed"}));}
function stringData(data:Record<string,unknown>){return Object.fromEntries(Object.entries(data).map(([key,val])=>[key,typeof val==="boolean"?val?"on":"":String(val)]));}
async function price(base:number){const location=await success(await post("/ops/configs/create",{kind:"pricing",scope:"transporter",title:`Test pricing ${base}`,...stringData({...defaultPricing("transporter"),baseNet:base}),reason:"Create test pricing"}));return location.split("/")[3].split("?")[0];}
describe("operations preparation",()=>{
  it("takes a formal quote through publication, fleet dispatch and sequential private delivery proof",async()=>{
    const now=Math.floor(Date.now()/1000);
    const token=()=>crypto.randomUUID().replaceAll("-","").repeat(2);
    function customerSession(id:string){
      const raw=token();
      ops.sqlite.prepare("INSERT INTO users(id,email) VALUES(?,?)").run(id,`${id}@example.test`);
      ops.sqlite.prepare("INSERT INTO customer_credentials(user_id,password_hash) VALUES(?,?)").run(id,dummyPasswordHash);
      ops.sqlite.prepare("INSERT INTO customer_sessions(token_hash,user_id,credential_version,expires_at) VALUES(?,?,1,?)").run(digest(raw),id,now+3600);
      return raw;
    }
    const own=customerSession("order-customer"),alien=customerSession("unrelated-customer");
    function customer(path:string,body?:unknown,raw=own) {
      return publicApp.fetch(new Request("https://moviloq.com/api/account"+path,{
        method:body?"POST":"GET",headers:{Origin:"https://moviloq.com",Cookie:`__Host-moviloq-customer=${raw}`,"Content-Type":"application/json"},
        body:body?JSON.stringify(body):undefined,
      }),{DB:ops.db,ENVIRONMENT:"production"});
    }
    async function partnerSession(id:string,kind:PartnerKind){
      const raw=token(),csrf=token(),origin=partnerOrigins[kind];
      ops.sqlite.prepare("INSERT INTO partner_accounts(resource_id,kind,email,password_hash) VALUES(?,?,?,?)")
        .run(id,kind,`${id}@example.test`,dummyPasswordHash);
      ops.sqlite.prepare("INSERT INTO partner_sessions(token_hash,resource_id,credential_version,expires_at) VALUES(?,?,1,?)")
        .run(digest(raw),id,now+3600);
      return (path:string,input?:Record<string,string>|FormData)=>{
        const body=input instanceof FormData ? input : input ? new URLSearchParams(input) : undefined;
        body?.set("csrf",csrf);
        return fetchPartner(new Request(origin+path,{method:body?"POST":"GET",headers:{
          Origin:origin,Accept:body?"application/json":"text/html",
          Cookie:`__Host-moviloq-${kind}-session=${raw}; __Host-moviloq-${kind}-csrf=${csrf}`,
        },body}),{DB:ops.db,ENVIRONMENT:"production"});
      };
    }
    for(const scope of ["fleet","driver","vehicle:transporter"]) await policy(scope);
    const fleet=await create("fleet"),driver=await create("driver",{fleet_id:fleet}),vehicle=await create("vehicle",{fleet_id:fleet});
    const independent=await create("driver"),individualVehicle=await create("vehicle");
    for(const resource of [fleet,driver,vehicle,independent,individualVehicle]) await approve(resource);
    await success(await post(`/ops/resource/${individualVehicle}/pair`,{version:version(individualVehicle),driver_id:independent,reason:"Verified independent vehicle assignment"}));
    const fleetRequest=await partnerSession(fleet,"fleet");
    const driverRequest=await partnerSession(driver,"driver");
    const independentRequest=await partnerSession(independent,"driver");
    const booking=blankBooking();
    booking.pickup.city="Frankfurt am Main";
    booking.cargo.description="Synthetic test crates";
    booking.dropoffs=[{...booking.dropoffs[0],city:"Berlin"},{...booking.dropoffs[0],city:"Hamburg"}];
    const submitted=await customer("/requests",{booking,key:crypto.randomUUID()});
    expect(submitted.status,await submitted.clone().text()).toBe(201);
    const {request:{id:requestId}}=await submitted.json() as {request:{id:string}};
    const utc=(hours:number)=>new Date(Date.now()+hours*3600000).toISOString().slice(0,16);
    const fields={amount:"398.50",currency:"USD",shipment:"ltl",terms:"Door-to-door transport",quote_expiry:utc(1),
      window_start:utc(2),window_end:utc(26),version:"0",address0:"Private Street 61",address1:"End Street 19",address2:"Warehouse 4",
      contact0:"Pickup Name",contact1:"Recipient One",contact2:"Recipient Two",phone0:"12345",phone1:"23456",phone2:"34567"};
    signIn("reviewer");
    expect((await post(`/ops/order-quotes/${requestId}`,fields)).status).toBe(403);
    signIn("owner");
    const path=await success(await post(`/ops/order-quotes/${requestId}`,fields));
    const id=path.split("/").at(-1)!;
    const order=()=>ops.sqlite.prepare("SELECT * FROM transport_orders WHERE id=?").get(id) as OrderRow;
    const v=()=>String(order().version);
    const detail=`/orders/${id}`, actions=detail+"/actions/";
    expect(order()).toMatchObject({status:"quoted",amount_minor:39850,currency:"USD"});
    expect((await customer(detail,undefined,alien)).status).toBe(404);
    expect((await fleetRequest(detail)).status).toBe(404);
    expect((await post(path+"/actions",{action:"publish",reason:"Unconfirmed publication",version:v()})).status).toBe(409);
    expect((await customer(detail+"/confirm",{version:order().version})).status).toBe(204);
    expect((await customer(`/requests/${requestId}/actions`,{action:"withdraw",version:2})).status).toBe(409);
    await success(await post(path+"/actions",{action:"publish",reason:"Customer confirmed",version:v()}));
    const published=await fleetRequest(detail);
    expect(published.status,await published.clone().text()).toBe(200);
    expect(await published.text()).not.toContain("Private Street 61");
    expect((await independentRequest(detail)).status).toBe(200);
    expect((await driverRequest("/order-pool")).status).toBe(403);
    expect((await fleetRequest(actions+"accept",{version:v()})).status).toBe(200);
    expect((await independentRequest(actions+"accept",{version:v(),pair:`${independent}:${individualVehicle}`})).status).toBe(404);
    expect(await(await fleetRequest(detail)).text()).toContain("Private Street 61");
    expect((await fleetRequest(actions+"assign",{version:v(),pair:`${independent}:${individualVehicle}`})).status).toBe(409);
    expect((await fleetRequest(actions+"assign",{version:v(),pair:`${driver}:${vehicle}`})).status).toBe(200);
    expect(await(await driverRequest(detail)).text()).not.toContain("Private Street 61");
    expect((await driverRequest(actions+"decline",{version:v(),note:"Unavailable for this assignment"})).status).toBe(200);
    expect(order()).toMatchObject({status:"awaiting_dispatch",driver_id:null});
    expect((await fleetRequest(actions+"assign",{version:v(),pair:`${driver}:${vehicle}`})).status).toBe(200);
    ops.sqlite.prepare("UPDATE transport_orders SET assignment_expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(id);
    expect((await driverRequest(actions+"approve_assignment",{version:v()})).status).toBe(409);
    await expireOrderAssignments(ops.db,revision);
    expect(order()).toMatchObject({status:"awaiting_dispatch",driver_id:null});
    expect((await fleetRequest(actions+"assign",{version:v(),pair:`${driver}:${vehicle}`})).status).toBe(200);
    for(const action of ["approve_assignment","arrive","pickup"]){
      const next=await driverRequest(actions+action,{version:v()});
      expect(next.status,await next.clone().text()).toBe(200);
    }
    const competingRequest=await customer("/requests",{booking,key:crypto.randomUUID()});
    const competition=(await competingRequest.json() as {request:{id:string}}).request.id;
    const competingPath=await success(await post(`/ops/order-quotes/${competition}`,fields));
    const competingOrder=`/orders/${competingPath.split("/").at(-1)}`;
    expect((await customer(competingOrder+"/confirm",{version:1})).status).toBe(204);
    await success(await post(competingPath+"/actions",{action:"publish",reason:"Customer confirmed",version:"2"}));
    expect((await fleetRequest(competingOrder)).status).toBe(404);
    expect((await fleetRequest(competingOrder+"/actions/accept",{version:"3"})).status).toBe(409);
    expect((await independentRequest(competingOrder+"/actions/accept",{version:"3",pair:`${independent}:${individualVehicle}`})).status).toBe(200);
    expect((await independentRequest(competingOrder+"/actions/arrive",{version:"4"})).status).toBe(200);
    expect((await independentRequest(competingOrder+"/actions/pickup",{version:"5"})).status).toBe(200);
    expect((await independentRequest(competingOrder+"/actions/sign",{version:"6",recipient:"Independent recipient",note:""})).status).toBe(200);
    expect((await independentRequest(competingOrder+"/actions/sign",{version:"7",recipient:"Independent recipient two",note:""})).status).toBe(200);
    expect((await driverRequest(actions+"issue",{version:v(),note:"Gate delay"})).status).toBe(200);
    expect((await driverRequest(actions+"sign",{version:v(),recipient:"Recipient One",note:""})).status).toBe(409);
    await success(await post(path+"/actions",{action:"resolve",reason:"Gate reopened",version:v()}));
    const proof=new FormData();
    proof.set("version",v());proof.set("recipient","Recipient One");proof.set("note","All cartons received");
    proof.set("file",new File(["%PDF-1.4\nsynthetic proof"],"proof.pdf",{type:"application/pdf"}));
    expect((await driverRequest(actions+"sign",proof)).status).toBe(200);
    expect(order()).toMatchObject({status:"in_transit",next_stop:2});
    expect((await driverRequest(actions+"sign",{version:v(),recipient:"Recipient Two",note:""})).status).toBe(200);
    expect(order()).toMatchObject({status:"delivered",next_stop:3});
    const read=await customer(detail);
    const {order:{proofs:[{id:receipt}]}}=await read.json() as {order:{proofs:{id:string}[]}};
    const filePath=detail+"/proofs/"+receipt;
    expect(await(await customer(filePath)).text()).toContain("synthetic proof");
    expect((await customer(filePath,undefined,alien)).status).toBe(404);
    expect((await independentRequest(filePath)).status).toBe(404);
    const hazardous=await customer("/requests",{booking:{...booking,cargo:{...booking.cargo,hazardous:true}},key:crypto.randomUUID()});
    const hazardRequest=(await hazardous.json() as {request:{id:string}}).request.id;
    const hazardPath=await success(await post(`/ops/order-quotes/${hazardRequest}`,fields));
    const hazardOrder=`/orders/${hazardPath.split("/").at(-1)}`;
    expect((await customer(hazardOrder+"/confirm",{version:1})).status).toBe(204);
    const hazardPublish={action:"publish",reason:"Reviewed shipment requirements",version:"2"};
    expect((await post(hazardPath+"/actions",hazardPublish)).status).toBe(422);
    await success(await post(hazardPath+"/actions",{...hazardPublish,target_fleet:fleet,hazard_reviewed:"on"}));
    expect((await fleetRequest(hazardOrder)).status).toBe(200);
    expect((await independentRequest(hazardOrder)).status).toBe(404);
    const withdrawal=await customer("/requests",{booking,key:crypto.randomUUID()});
    const withdrawId=(await withdrawal.json() as {request:{id:string}}).request.id;
    const withdrawPath=await success(await post(`/ops/order-quotes/${withdrawId}`,fields));
    expect((await customer(`/requests/${withdrawId}/actions`,{action:"withdraw",version:2})).status).toBe(204);
    const withdrawn=await customer(`/orders/${withdrawPath.split("/").at(-1)}`);
    expect((await withdrawn.json() as {order:OrderRow}).order.status).toBe("cancelled");
  });
  it("activates scoped partner access, records fleet changes, and revokes sessions on reissue",async()=>{
    const fleet=await create("fleet",{name:"Fleet Portal A"});
    const otherFleet=await create("fleet",{name:"Fleet Portal B"});
    const driver=await create("driver",{fleet_id:fleet,name:"Driver Portal A"});
    const otherDriver=await create("driver",{fleet_id:otherFleet,name:"Driver Portal B"});
    const foreignDocument=await upload(otherDriver);
    expect(foreignDocument.status).toBe(303);
    const docId=lastDoc(otherDriver).id;

    const invite=async(resource:string,email:string)=>{
      const issued=await post(`/ops/resource/${resource}/partner-account`,{action:"invite",email,reason:"Verified test partner"});
      expect(issued.status).toBe(201);
      expect(issued.headers.get("cache-control")).toBe("no-store");
      const content=await issued.text();
      expect(content).toContain(`href="${partnerOrigins[row(resource).kind as PartnerKind]}/activate"`);
      const code=content.match(/<code[^>]*>([a-f0-9]{64})<\/code>/)?.[1];
      expect(code).toBeTruthy();
      expect(ops.sqlite.prepare("SELECT invitation_hash FROM partner_accounts WHERE resource_id=?").get(resource)?.invitation_hash).toBe(digest(code!));
      return code!;
    };
    const path=`/ops/resource/${fleet}/partner-account`;
    signIn("operations");
    expect((await post(path,{action:"invite",email:"fleet@example.test",reason:"Test permission"})).status).toBe(403);
    signIn("owner");
    const fleetCode=await invite(fleet,"fleet@example.test");
    const driverCode=await invite(driver,"driver@example.test");
    const partnerCookies=new Map<string,string>();
    async function partner(path:string,body?:URLSearchParams|FormData,requestOrigin?:string,accept="") {
      const kind=path.split("/")[1] as PartnerKind;
      const host=partnerOrigins[kind];
      const cookie=[...partnerCookies].filter(([key])=>key.startsWith(`__Host-moviloq-${kind}-`)).map(([key,value])=>`${key}=${value}`).join("; ");
      if(body && !body.has("csrf")) body.set("csrf",partnerCookies.get(`__Host-moviloq-${kind}-csrf`) ?? "");
      const response=await fetchPartner(new Request(host+(path.slice(kind.length+1) || "/"),{
        method:body?"POST":"GET",headers:{Cookie:cookie,...(body?{Origin:requestOrigin ?? host}:{}),Accept:accept},body,
      }),{DB:ops.db,ENVIRONMENT:"production"});
      for(const entry of response.headers.getSetCookie()){
        const [pair]=entry.split(";");
        const [key,value]=pair.split("=");
        partnerCookies.set(key,value);
      }
      return response;
    }
    const password="Synthetic portal test password";
    for(const [kind,code] of [["fleet",fleetCode],["driver",driverCode]] as const){
      const anonymous=await partner(`/${kind}`);
      expect(anonymous.headers.get("location")).toBe("/login");
      expect(anonymous.headers.getSetCookie()[0]).toMatch(new RegExp(`^__Host-moviloq-${kind}-csrf=.*; Path=/;`));
      expect(anonymous.headers.getSetCookie()[0]).not.toMatch(/; Domain=/i);
      const data=()=>new URLSearchParams({email:`${kind}@example.test`,password,code});
      const sibling=kind==="fleet"?partnerOrigins.driver:partnerOrigins.fleet;
      expect((await partner(`/${kind}/activate`,data(),sibling)).status).toBe(403);
      expect((await partner(`/${kind}/activate`,data())).status).toBe(303);
      expect((await partner(`/${kind}/activate`,data())).status).toBe(401);
      const login=await partner(`/${kind}/login`,data());
      expect(login.headers.get("location")).toBe("/");
      expect(login.headers.getSetCookie().find(cookie=>cookie.startsWith(`__Host-moviloq-${kind}-session=`))).toMatch(/; Path=\/;.*HttpOnly.*Secure/i);
    }
    const list=await partner("/fleet/drivers");
    const listHtml=await list.text();
    expect(list.headers.get("content-security-policy")).toMatch(/script-src 'sha256-/);
    expect(listHtml).toContain('href="/drivers" aria-current="page"');
    expect(listHtml).toContain("/drivers/new");
    expect(listHtml).toContain(`/records/${driver}/forms/edit`);
    expect(listHtml).toContain("Driver Portal A");
    expect(listHtml).not.toContain("Driver Portal B");
    const fragment=async(path:string)=>partner(path,undefined,undefined,"application/json");
    const editResponse=await fragment(`/fleet/records/${driver}/forms/edit`);
    expect(editResponse.status).toBe(200);
    const edit=await editResponse.json() as {form:string};
    expect(edit.form).toContain('value="Driver Portal A"');
    expect(edit.form).not.toContain('name="fleet_id"');
    expect((await fragment(`/fleet/records/${otherDriver}/forms/edit`)).status).toBe(404);
    expect((await fragment("/driver/forms/edit")).status).toBe(200);
    expect((await partner("/driver/documents")).status).toBe(200);
    expect((await partner("/driver/membership")).status).toBe(200);
    const stale=await partner(`/fleet/records/${driver}/save`,new URLSearchParams({version:"0"}),undefined,"application/json");
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({error:"VERSION_CONFLICT",message:expect.any(String)});
    const updated=await partner(`/fleet/records/${driver}/save`,new URLSearchParams({
      version:version(driver),name:"Updated Portal Driver",vehicleClasses:"transporter",
    }),undefined,"application/json");
    expect(await updated.json()).toEqual({saved:true});
    expect(row(driver).name).toBe("Updated Portal Driver");
    expect((await partner(`/fleet/records/${otherDriver}/documents/${docId}`)).status).toBe(404);
    expect((await partner(`/fleet/records/${otherDriver}/save`,new URLSearchParams({name:"Other"}))).status).toBe(404);
    expect((await partner(`/driver/records/${fleet}`)).status).toBe(404);
    const wrongRole=await fetchPartner(new Request(partnerOrigins.fleet,{
      headers:{Cookie:`__Host-moviloq-fleet-session=${partnerCookies.get("__Host-moviloq-driver-session")}`},
    }),{DB:ops.db,ENVIRONMENT:"production"});
    expect(wrongRole.headers.get("location")).toBe("/login");
    const oldCookie=await fetchPartner(new Request(partnerOrigins.fleet,{
      headers:{Cookie:`__Secure-moviloq-fleet-session=${partnerCookies.get("__Host-moviloq-fleet-session")}`},
    }),{DB:ops.db,ENVIRONMENT:"production"});
    expect(oldCookie.headers.get("location")).toBe("/login");

    const form=new URLSearchParams({name:"New Partner Vehicle",vehicleClass:"transporter",country:"DE",registration:"TEST 100",
      capacityKg:"1000",lengthCm:"320",widthCm:"140",heightCm:"180",consent:"on",fleet_id:otherFleet});
    const location=await success(await partner("/fleet/vehicles/new",form));
    const vehicle=location.split("/")[2].split("?")[0];
    expect(row(vehicle)).toMatchObject({fleet_id:fleet,status:"draft"});
    expect((await partner(`/fleet/records/${vehicle}/pair`,new URLSearchParams({version:version(vehicle),driver_id:otherDriver}))).status).toBe(404);
    const attachment=new FormData();
    attachment.set("file",new File(["%PDF-1.4\nsynthetic file"],"synthetic.pdf",{type:"application/pdf"}));
    attachment.set("document_type","vehicle_registration");
    attachment.set("expires_on","2099-01-01");
    attachment.set("version",version(vehicle));
    await success(await partner(`/fleet/records/${vehicle}/documents`,attachment));
    const file=await partner(`/fleet/records/${vehicle}/documents/${lastDoc(vehicle).id}`);
    expect(await file.text()).toContain("synthetic file");
    expect(file.headers.get("content-disposition")).toMatch(/^attachment/);
    expect((await partner(`/fleet/records/${vehicle}/submit`,new URLSearchParams({version:"1"}))).status).toBe(409);
    await success(await partner(`/fleet/records/${vehicle}/submit`,new URLSearchParams({version:version(vehicle)})));
    expect(row(vehicle).status).toBe("submitted");
    expect(ops.sqlite.prepare("SELECT actor_role FROM ops_events WHERE action='resource.submit' AND resource_id=?").get(vehicle)?.actor_role).toBe("fleet");
    await invite(fleet,"fleet@example.test");
    expect((await partner("/fleet")).headers.get("location")).toBe("/login");
    expect((await partner("/driver")).status).toBe(200);
    await success(await post(`/ops/resource/${driver}/partner-account`,{action:"disable",reason:"End test access"}));
    expect((await partner("/driver")).headers.get("location")).toBe("/login");
  });
  it("explains missing policy on HTML and JSON review failures without mutating records",async()=>{
    const id=await create("fleet",{name:'Missing policy <img src=x onerror=alert(1)>'});await success(await post(`/ops/resource/${id}/status`,{version:version(id),action:"submit",reason:"Submit fixture"}));
    const data={version:version(id),action:"approve",reason:"Check prerequisites"};const endpoint=`/ops/reviews/resource/${id}/status`;const before=await revision(ops.db);
    const response=await post(endpoint,data,origin,"application/json");expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({error:"REVIEW_NOT_READY",issues:[{code:"policy_missing",detail:expect.stringContaining("当前附件 0 份"),actions:expect.arrayContaining([{href:"/ops/configs?kind=requirements&scope=fleet",label:expect.any(String)},{href:`/ops/resource/${id}#documents`,label:expect.any(String)}])}]});
    const html=await(await post(endpoint,data)).text();expect(html).toContain("尚未满足审核条件");expect(html).toContain('data-issue-code="policy_missing"');expect(html).toContain("&lt;img");expect(html).not.toContain('<img src=x');expect(html).toContain("返回档案审核 / 刷新检查");
    expect(await revision(ops.db)).toBe(before);expect(row(id).status).toBe("submitted");
    const review=await(await request(`/ops/reviews/resource/${id}`)).text();expect(review).toContain('data-issue-code="policy_missing"');expect(review).not.toContain('data-issue-code="review_required"');
    signIn("reviewer");const limited=await(await post(endpoint,data,origin,"application/json")).json() as {issues:{actions:{href:string}[];detail:string}[]};expect(limited.issues[0].detail).toContain("请联系管理员");expect(limited.issues.flatMap(item=>item.actions).some(action=>action.href.startsWith("/ops/config"))).toBe(false);
    signIn("operations");const forbidden=await post(endpoint,data,origin,"application/json");expect(forbidden.status).toBe(403);expect(await forbidden.json()).not.toHaveProperty("issues");
  });
  it("distinguishes missing, pending, corrected and expired latest documents with exact handling links",async()=>{
    const id=await create("driver");await policy("driver");await success(await post(`/ops/resource/${id}/status`,{version:version(id),action:"submit",reason:"Submit fixture"}));
    const check=async()=>await(await post(`/ops/reviews/resource/${id}/status`,{version:version(id),action:"approve",reason:"Review documents"},origin,"application/json")).json() as {issues:{code:string;message:string;detail:string;actions:{href:string;label:string}[]}[]};
    expect((await check()).issues).toMatchObject([{code:"document_missing",message:expect.stringContaining("其他资料"),actions:[{href:`/ops/resource/${id}#documents`}]}]);
    await success(await upload(id));let doc=lastDoc(id);
    expect((await check()).issues).toMatchObject([{code:"document_pending",actions:[{href:`/ops/document/${doc.id}`}]}]);
    await success(await post(`/ops/document/${doc.id}/review`,{version:String(doc.version),action:"needs_info",reason:"Missing page"}));
    expect((await check()).issues).toMatchObject([{code:"document_correction",message:expect.stringContaining("待补件"),actions:expect.arrayContaining([{href:`/ops/resource/${id}#documents`,label:expect.any(String)}])}]);
    await success(await upload(id));doc=lastDoc(id);await success(await post(`/ops/document/${doc.id}/review`,{version:String(doc.version),action:"approved",reason:"Evidence checked"}));
    ops.sqlite.prepare("UPDATE ops_documents SET expires_on='2000-01-01' WHERE id=?").run(doc.id);
    expect((await check()).issues).toMatchObject([{code:"document_expired",detail:expect.stringContaining("2000-01-01"),actions:[{href:`/ops/resource/${id}#documents`}]}]);
    await success(await upload(id));const current=lastDoc(id);const sequence=ops.sqlite.prepare("SELECT sequence FROM ops_documents WHERE id=?").get(current.id)?.sequence;const pending=await check();expect(pending.issues).toMatchObject([{code:"document_pending",detail:expect.stringContaining(`第 ${sequence} 版`),actions:[{href:`/ops/document/${current.id}`}]}]);expect(JSON.stringify(pending)).not.toContain(doc.id);
    expect((await request(`/ops/resource/${id}`)).status).toBe(200);
  });
  it("only explains authorization on a blocked submission and links fleet and driver blockers",async()=>{
    const fleet=await create("fleet",{authorized:""});const submission=await post(`/ops/resource/${fleet}/status`,{version:version(fleet),action:"submit",reason:"Missing authorization"},origin,"application/json");expect(submission.status).toBe(422);expect(await submission.json()).toMatchObject({issues:[{code:"authorization_missing",actions:[{href:`/ops/resource/${fleet}#authorized`}]}]});expect(row(fleet).status).toBe("draft");
    const driver=await create("driver",{fleet_id:fleet});const vehicle=await create("vehicle",{fleet_id:fleet});
    // Synthetic database setup for a previously paired driver becoming ineligible.
    ops.sqlite.prepare("UPDATE ops_resources SET driver_id=?,status='submitted' WHERE id=?").run(driver,vehicle);
    const response=await post(`/ops/reviews/resource/${vehicle}/status`,{version:version(vehicle),action:"approve",reason:"Resolve associated records"},origin,"application/json");const body=await response.json() as {issues:{code:string;actions:{href:string}[]}[]};
    expect(body.issues).toEqual(expect.arrayContaining([expect.objectContaining({code:"fleet_not_ready",actions:expect.arrayContaining([expect.objectContaining({href:`/ops/reviews/resource/${fleet}`})])}),expect.objectContaining({code:"driver_not_ready",actions:expect.arrayContaining([expect.objectContaining({href:`/ops/reviews/resource/${driver}`}),expect.objectContaining({href:`/ops/resource/${vehicle}#pairing`})])})]));
    const html=await(await request(`/ops/resource/${vehicle}`)).text();for(const anchor of ["submission","documents","pairing"])expect(html).toContain(`id="${anchor}"`);
  });
  it("filters checklist links to the right scope, preserves draft/scheduled rows, and prefills creation",async()=>{
    const make=async(scope:string)=>{const location=await success(await post("/ops/configs/create",{kind:"requirements",scope,title:`Checklist ${scope}`,requiredDocuments:["other"],locallyConfirmed:"on",reason:"Prepare draft checklist"}));return location.split("/")[3].split("?")[0];};
    const fleet=await make("fleet");const vehicle=await make("vehicle:transporter");await make("driver");
    const filtered=await(await request("/ops/configs?kind=requirements&scope=vehicle%3Atransporter")).text();expect(filtered).toContain(`href="/ops/config/${vehicle}"`);expect(filtered).not.toContain(`href="/ops/config/${fleet}"`);expect(filtered).toContain('href="/ops/configs/new?kind=requirements&amp;scope=vehicle%3Atransporter"');
    const id=await create("vehicle");await success(await post(`/ops/resource/${id}/status`,{version:version(id),action:"submit",reason:"Submit fixture"}));
    const check=async()=>await(await post(`/ops/reviews/resource/${id}/status`,{version:version(id),action:"approve",reason:"Policy must be active"},origin,"application/json")).json();
    expect(await check()).toMatchObject({issues:[{code:"policy_missing"}]});
    await success(await post(`/ops/config/${vehicle}/publish`,{version:"1",effective_at:new Date(Date.now()+86400000).toISOString().slice(0,16),reason:"Schedule checklist"}));expect(await check()).toMatchObject({issues:[{code:"policy_missing"}]});
    expect(await(await request("/ops/configs?kind=requirements&scope=vehicle%3Atransporter")).text()).toContain("等待生效");
    expect((await request("/ops/configs?kind=requirements&scope=invalid")).status).toBe(422);
    signIn("reviewer");expect((await request("/ops/configs?kind=requirements&scope=fleet")).status).toBe(403);
  });
  it("renders vehicle list creation and review dialogs with correct fields, actions and role boundaries",async()=>{
    const fleet=await create();const vehicle=await create("vehicle",{fleet_id:fleet});
    const response=await request("/ops/resources/vehicle");const html=await response.text();
    for(const item of ['id="vehicle-create-dialog"','id="vehicle-review-dialog"','data-vehicle-review aria-haspopup="dialog"','name="return_to" value="vehicle-list"','name="registration"','name="vehicleClass"','name="capacityKg"','name="lengthCm"','name="widthCm"','name="heightCm"',`value="${fleet}"`,"新增车辆","保存车辆","审核编辑"])expect(html).toContain(item);
    expect(html).toContain(`href="/ops/resource/${vehicle}">编辑`);expect(html).not.toContain('name="driver_id"');
    for(const hash of [resourceDialogHash,resourceReviewHash])expect(response.headers.get("Content-Security-Policy")).toContain(hash);
    expect(response.headers.get("Content-Security-Policy")).not.toContain("unsafe-inline");
    signIn("operations");const operator=await(await request("/ops/resources/vehicle")).text();expect(operator).toContain('id="vehicle-create-dialog"');expect(operator).toContain(">查看审核</a>");expect(operator).not.toContain(">审核编辑</a>");
    signIn("reviewer");const reviewer=await(await request("/ops/resources/vehicle")).text();expect(reviewer).not.toContain('id="vehicle-create-dialog"');expect(reviewer).toContain('id="vehicle-review-dialog"');expect(reviewer).toContain(">审核编辑</a>");expect(reviewer).not.toContain(">编辑</a>");
    jar.clear();expect((await request("/ops/resources/vehicle")).headers.get("location")).toBe("/login");
  });
  it("creates an audited vehicle draft with dimensions and fleet while rejecting invalid or duplicate modal records",async()=>{
    const fleet=await create();const driver=await create("driver");
    const data={...common,name:"Modal vehicle",fleet_id:fleet,vehicleClass:"transporter",registration:"F QA 123",country:"DE",capacityKg:"1000",lengthCm:"320",widthCm:"140",heightCm:"180",equipment:"Tail lift",return_to:"vehicle-list"};
    const invalidCases:Record<string,string>[]=[{capacityKg:"0"},{capacityKg:"44001"},{lengthCm:""},{widthCm:"401"},{heightCm:"501"},{registration:""},{country:"XX"},{fleet_id:"missing-fleet"},{fleet_id:driver}];
    for(const extra of invalidCases){const response=await post("/ops/resources/vehicle/create",{...data,...extra},origin,"application/json");expect([422,404]).toContain(response.status);expect(await response.json()).toHaveProperty("message");}
    expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_resources WHERE kind='vehicle'").get()?.n).toBe(0);
    const response=await post("/ops/resources/vehicle/create",data,origin,"application/json");expect(response.status).toBe(201);expect(await response.json()).toEqual({redirect:"/ops/resources/vehicle?created=1"});
    const vehicle=ops.sqlite.prepare("SELECT * FROM ops_resources WHERE kind='vehicle'").get() as ResourceRow;
    expect(vehicle).toMatchObject({status:"draft",fleet_id:fleet,driver_id:null,registration:"DE:FQA123",version:1});expect(JSON.parse(vehicle.data_json)).toMatchObject({vehicleClass:"transporter",capacityKg:1000,lengthCm:320,widthCm:140,heightCm:180,equipment:"Tail lift"});
    const before=ops.sqlite.prepare("SELECT count(*) n FROM ops_events").get()?.n;
    const duplicate=await post("/ops/resources/vehicle/create",{...data,name:"Duplicate vehicle",registration:"f qa123"},origin,"application/json");expect(duplicate.status).toBe(409);expect(await duplicate.json()).toHaveProperty("message");expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_events").get()?.n).toBe(before);
    expect(ops.sqlite.prepare("SELECT count(*) n FROM users").get()?.n).toBe(0);
    signIn("reviewer");expect((await post("/ops/resources/vehicle/create",data,origin,"application/json")).status).toBe(403);
    signIn("owner");expect((await post("/ops/resources/vehicle/create",data,"https://untrusted.example","application/json")).status).toBe(403);
    expect(await success(await post("/ops/resources/vehicle/create",{...data,registration:"F QA 124"}))).toBe("/ops/resources/vehicle?created=1");
    const fallback=await success(await post("/ops/resources/vehicle/create",{...data,registration:"F QA 125",return_to:"https://untrusted.example"}));expect(fallback).toMatch(/^\/ops\/resource\//);
    expect(await(await request("/ops/resources/vehicle?created=1")).text()).toContain("车辆已新增并保存为草稿");
  });
  it("renders driver creation and review dialogs with scoped scripts and role-specific actions",async()=>{
    const fleet=await create();const driver=await create("driver",{fleet_id:fleet});
    const response=await request("/ops/resources/driver");const html=await response.text();
    for(const item of ['id="driver-create-dialog"','id="driver-review-dialog"','data-driver-review aria-haspopup="dialog"','name="return_to" value="driver-list"','name="vehicleClasses"',`value="${fleet}"`,"新增司机","审核编辑"])expect(html).toContain(item);
    expect(html).toContain(`href="/ops/resource/${driver}">编辑`);
    for(const hash of [resourceDialogHash,resourceReviewHash])expect(response.headers.get("Content-Security-Policy")).toContain(hash);
    expect(response.headers.get("Content-Security-Policy")).not.toContain("unsafe-inline");
    expect((await request("/ops/resources/fleet")).headers.get("Content-Security-Policy")).not.toContain(resourceReviewHash);
    signIn("operations");const operator=await(await request("/ops/resources/driver")).text();expect(operator).toContain("新增司机");expect(operator).toContain(">查看审核</a>");expect(operator).not.toContain(">审核编辑</a>");
    signIn("reviewer");const reviewer=await(await request("/ops/resources/driver")).text();expect(reviewer).not.toContain('id="driver-create-dialog"');expect(reviewer).toContain('id="driver-review-dialog"');expect(reviewer).toContain(">审核编辑</a>");
  });
  it("creates audited driver drafts with fleet and multiple vehicle classes and validates modal input",async()=>{
    const fleet=await create();const data={...common,name:"Modal driver",fleet_id:fleet,vehicleClasses:["caddy","transporter"],return_to:"driver-list"};
    const invalidCases:Record<string,string|string[]>[]=[{vehicleClasses:[]},{fleet_id:"missing-fleet"},{phone:"not a phone"}];
    for(const extra of invalidCases){
      const response=await post("/ops/resources/driver/create",{...data,...extra},origin,"application/json");expect([422,404]).toContain(response.status);expect(await response.json()).toHaveProperty("message");
    }
    expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_resources WHERE kind='driver'").get()?.n).toBe(0);
    const response=await post("/ops/resources/driver/create",data,origin,"application/json");expect(response.status).toBe(201);expect(await response.json()).toEqual({redirect:"/ops/resources/driver?created=1"});
    const driver=ops.sqlite.prepare("SELECT * FROM ops_resources WHERE kind='driver'").get() as ResourceRow;
    expect(driver).toMatchObject({status:"draft",fleet_id:fleet});expect(JSON.parse(driver.data_json).vehicleClasses).toEqual(["caddy","transporter"]);
    expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_events WHERE resource_id=?").get(driver.id)?.n).toBe(1);expect(ops.sqlite.prepare("SELECT count(*) n FROM users").get()?.n).toBe(0);
    signIn("reviewer");expect((await post("/ops/resources/driver/create",data,origin,"application/json")).status).toBe(403);
    signIn("owner");expect((await post("/ops/resources/driver/create",data,"https://untrusted.example","application/json")).status).toBe(403);
  });
  it.each(["driver","vehicle"])("serves authenticated escaped %s review fragments with unchanged permissions",async kind=>{
    const fleet=await create();const id=await create(kind,{name:'Record <script>alert("x")</script>'});
    await success(await post(`/ops/resource/${id}/status`,{version:version(id),action:"submit",reason:"Submit fixture"}));
    const path=`/ops/reviews/resource/${id}?dialog=1`;const response=await request(path);const html=await response.text();
    expect(html).toContain(`data-resource-id="${id}"`);expect(html).toContain("&lt;script&gt;");expect(html).not.toContain("<script>");expect(html).not.toContain("<html");expect(html).not.toContain("<nav");expect(html).not.toContain(`action="/ops/resource/${id}/save"`);expect(html).toContain('value="approve"');
    expect(html).toContain(`data-resource-kind="${kind}"`);expect(html).toContain(`id="${kind}-review-reason"`);expect(html).not.toContain('id="reason"');
    expect(response.headers.get("Cache-Control")).toContain("no-store");expect((await request(`/ops/reviews/resource/${fleet}?dialog=1`)).status).toBe(422);
    signIn("operations");expect(await(await request(path)).text()).not.toContain('value="approve"');
    signIn("reviewer");expect(await(await request(path)).text()).toContain('value="approve"');
    jar.clear();expect((await request(path)).headers.get("location")).toBe("/login");
  });
  it.each(["driver","vehicle"])("validates AJAX %s decisions, preserves versions and audit, and allows reviewed evidence approval",async kind=>{
    const id=await create(kind);await success(await post(`/ops/resource/${id}/status`,{version:version(id),action:"submit",reason:"Submit fixture"}));
    const path=`/ops/reviews/resource/${id}/status`;const data={version:version(id),action:"approve",reason:"Driver review"};
    const early=await post(path,data,origin,"application/json");expect(early.status).toBe(422);expect(await early.json()).toMatchObject({error:"REVIEW_NOT_READY",message:expect.any(String)});
    signIn("operations");expect((await post(path,{...data,action:"reject"},origin,"application/json")).status).toBe(403);
    signIn("reviewer");expect((await post(path,{...data,action:"reject"},"https://untrusted.example","application/json")).status).toBe(403);
    const stale=await post(path,{...data,action:"reject",version:"0"},origin,"application/json");expect(stale.status).toBe(409);expect(await stale.json()).toMatchObject({error:"VERSION_CONFLICT"});
    expect((await post(path,{...data,reason:""},origin,"application/json")).status).toBe(422);
    const needs=await post(path,{...data,action:"needs_info"},origin,"application/json");expect(needs.status).toBe(200);expect(await needs.json()).toEqual({saved:true,id});expect(row(id).status).toBe("needs_info");
    expect((await post(path,{...data,action:"needs_info"},origin,"application/json")).status).toBe(409);
    expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_events WHERE action='resource.needs_info'").get()?.n).toBe(1);
    signIn("owner");await policy(kind==="driver"?"driver":"vehicle:transporter");await success(await upload(id));const doc=lastDoc(id);await success(await post(`/ops/document/${doc.id}/review`,{version:String(doc.version),action:"approved",reason:"Evidence checked"}));
    expect(row(id).status).toBe("submitted");
    const approved=await post(path,{...data,version:version(id)},origin,"application/json");expect(approved.status).toBe(200);expect(await approved.json()).toEqual({saved:true,id});expect(row(id).status).toBe("approved");
    for(const [action,status]of [["suspend","suspended"],["restore","submitted"],["reject","rejected"]]){
      expect((await post(path,{...data,action,version:version(id)},origin,"application/json")).status).toBe(200);expect(row(id).status).toBe(status);
    }
    expect(ops.sqlite.prepare("SELECT count(*) n FROM users").get()?.n).toBe(0);
  });
  it("shows a fleet creation dialog and right-side actions scoped to staff permissions",async()=>{
    const id=await create();const res=await request("/ops/resources/fleet");const html=await res.text();
    expect(html).toContain('id="fleet-create-dialog"');expect(html).toContain('aria-haspopup="dialog"');expect(html).toContain("新增车队");expect(html).toContain('name="return_to" value="fleet-list"');
    const actions=html.match(/<div class="row-actions">([\s\S]*?)<\/div>/)?.[1];
    expect(actions).toContain(`href="/ops/resource/${id}">编辑`);expect(actions).toContain(`href="/ops/reviews/resource/${id}">审核编辑`);
    expect(res.headers.get("Content-Security-Policy")).toContain(`script-src '${resourceDialogHash}'`);expect(res.headers.get("Content-Security-Policy")).not.toContain("unsafe-inline");
    expect((await request("/login")).headers.get("Content-Security-Policy")).not.toContain("script-src");
    signIn("operations");const operator=await(await request("/ops/resources/fleet")).text();expect(operator).toContain('id="fleet-create-dialog"');expect(operator).toContain(">查看审核</a>");expect(operator).not.toContain(">审核编辑</a>");
    signIn("reviewer");const reviewer=await(await request("/ops/resources/fleet")).text();expect(reviewer).not.toContain('id="fleet-create-dialog"');expect(reviewer).not.toContain(">编辑</a>");expect(reviewer).toContain(">审核编辑</a>");
    expect(await(await request("/ops/resources/driver")).text()).not.toContain('id="fleet-create-dialog"');
  });
  it("saves a modal fleet as an audited draft with a fixed list redirect and supports non-JS fallback",async()=>{
    const fields={...common,name:"Modal fleet",legalName:"Modal company",return_to:"fleet-list"};
    const response=await post("/ops/resources/fleet/create",fields,origin,"application/json");expect(response.status).toBe(201);expect(await response.json()).toEqual({redirect:"/ops/resources/fleet?created=1"});
    expect(ops.sqlite.prepare("SELECT kind,status FROM ops_resources").get()).toMatchObject({kind:"fleet",status:"draft"});expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_events WHERE action='resource.created'").get()?.n).toBe(1);expect(ops.sqlite.prepare("SELECT count(*) n FROM users").get()?.n).toBe(0);
    expect(await success(await post("/ops/resources/fleet/create",{...fields,name:"Fallback fleet"}))).toBe("/ops/resources/fleet?created=1");
    const external=await success(await post("/ops/resources/fleet/create",{...fields,return_to:"https://untrusted.example"}));expect(external).toMatch(/^\/ops\/resource\//);
    expect(await(await request("/ops/resources/fleet?created=1")).text()).toContain("车队已新增并保存为草稿");
  });
  it("returns modal validation errors without writes and does not bypass CSRF or reviewer permissions",async()=>{
    const fields={...common,name:"Modal fleet",legalName:"Modal company",return_to:"fleet-list"};
    const invalid=await post("/ops/resources/fleet/create",{...fields,phone:"invalid phone"},origin,"application/json");expect(invalid.status).toBe(422);expect(await invalid.json()).toMatchObject({error:"INVALID_INPUT",message:expect.stringContaining("phone")});
    const forged=await post("/ops/resources/fleet/create",fields,"https://untrusted.example","application/json");expect(forged.status).toBe(403);expect(await forged.json()).toMatchObject({error:"INVALID_CSRF"});
    signIn("reviewer");const denied=await post("/ops/resources/fleet/create",fields,origin,"application/json");expect(denied.status).toBe(403);expect(await denied.json()).toMatchObject({error:"FORBIDDEN"});
    expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_resources").get()?.n).toBe(0);expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_events WHERE actor_role!='automation'").get()?.n).toBe(0);
  });
  it("groups lists under their parent menus and keeps dedicated review navigation active",async()=>{
    const fleet=await create();
    const html=await(await request("/ops/resources/fleet")).text();
    for(const [kind,title]of [["fleet","车队列表"],["driver","司机列表"],["vehicle","车辆列表"]]) {
      const group=new RegExp(`<details[^>]*data-menu="${kind}"[^>]*>([\\s\\S]*?)</details>`).exec(html)?.[1];
      expect(group).toContain(`href="/ops/resources/${kind}"`);expect(group).toContain(title);
    }
    expect(html).toContain('<h1>车队列表</h1>');
    const reviewHtml=await(await request(`/ops/reviews/resource/${fleet}`)).text();
    expect(reviewHtml).toContain('href="/ops/reviews/fleet" aria-current="page"');
    expect(reviewHtml).not.toContain('href="/ops/resources/fleet" aria-current="page"');
    expect(reviewHtml).not.toContain('action="/ops/resource/'+fleet+'/save"');
    expect(reviewHtml).toContain("档案审核资料（只读）");
    await success(await request("/ops/language/en"));
    const english=await(await request("/ops/reviews/driver")).text();
    expect(english).toContain("Driver management");expect(english).toContain('<h1>Driver reviews</h1>');
    signIn("reviewer");const reviewer=await(await request("/ops/reviews/fleet")).text();
    expect(reviewer).not.toContain('href="/ops/staff"');expect(reviewer).not.toContain('href="/ops/configs"');
  });
  it("separates review queues by resource kind, status and latest document version",async()=>{
    const entries=[];
    for(const kind of ["fleet","driver","vehicle"]){
      const id=await create(kind,{name:`Queue-only ${kind}`});
      expect(await(await request(`/ops/reviews/${kind}`)).text()).not.toContain(`Queue-only ${kind}`);
      await success(await upload(id));await success(await post(`/ops/resource/${id}/status`,{version:version(id),action:"submit",reason:"Queue separation test"}));
      entries.push({kind,id,doc:lastDoc(id).id});
    }
    for(const entry of entries){
      const html=await(await request(`/ops/reviews/${entry.kind}`)).text();
      expect(html).toContain(`Queue-only ${entry.kind}`);expect(html).toContain(`/ops/document/${entry.doc}`);
      for(const other of entries.filter(row=>row.kind!==entry.kind)){expect(html).not.toContain(`Queue-only ${other.kind}`);expect(html).not.toContain(`/ops/document/${other.doc}`);}
    }
    const fleet=entries[0];await success(await upload(fleet.id));
    const html=await(await request("/ops/reviews/fleet")).text();expect(html).not.toContain(`/ops/document/${fleet.doc}`);expect(html).toContain(`/ops/document/${lastDoc(fleet.id).id}`);
    await success(await post(`/ops/reviews/resource/${fleet.id}/status`,{version:version(fleet.id),action:"needs_info",reason:"Missing fleet pages"}));
    const needs=await(await request("/ops/reviews/fleet?status=needs_info")).text();expect(needs).toContain("Queue-only fleet");expect(needs).not.toContain("Queue-only driver");
    for(const path of ["/ops/reviews/invalid","/ops/reviews/fleet?status=invalid","/ops/reviews/driver?record_page=0","/ops/reviews/vehicle?document_page=-1"]){expect((await request(path)).status).toBe(422);}
    jar.clear();expect((await request("/ops/reviews/fleet")).status).toBe(303);expect((await request(`/ops/reviews/resource/${fleet.id}`)).status).toBe(303);
  });
  it("moves decisions out of maintenance pages and enforces permissions on both status endpoints",async()=>{
    const id=await create();await success(await post(`/ops/resource/${id}/status`,{version:version(id),action:"submit",reason:"Submit review fixture"}));
    const recordHtml=await(await request(`/ops/resource/${id}`)).text();expect(recordHtml).not.toContain('value="approve"');expect(recordHtml).toContain(`/ops/reviews/resource/${id}`);
    const reviewHtml=await(await request(`/ops/reviews/resource/${id}`)).text();expect(reviewHtml).toContain(`action="/ops/reviews/resource/${id}/status"`);expect(reviewHtml).toContain('value="approve"');
    const endpoint=`/ops/reviews/resource/${id}/status`;
    expect((await post(endpoint,{version:version(id),action:"approve",reason:"Missing required evidence"})).status).toBe(422);
    const before=ops.sqlite.prepare("SELECT count(*) n FROM ops_events").get()?.n;
    signIn("operations");expect(await(await request(`/ops/reviews/resource/${id}`)).text()).not.toContain('value="approve"');
    for(const path of [endpoint,`/ops/resource/${id}/status`])expect((await post(path,{version:version(id),action:"reject",reason:"Unauthorized decision"})).status).toBe(403);
    signIn("reviewer");expect((await post(endpoint,{version:version(id),action:"reject",reason:"Forged origin"},"https://untrusted.example")).status).toBe(403);
    expect((await post(endpoint,{version:"0",action:"reject",reason:"Old version"})).status).toBe(409);
    expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_events").get()?.n).toBe(before);
    const location=await success(await post(endpoint,{version:version(id),action:"reject",reason:"Document inconsistency"}));expect(location).toBe(`/ops/reviews/resource/${id}?saved=1`);expect(row(id).status).toBe("rejected");
    expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_events WHERE action='resource.reject'").get()?.n).toBe(1);
  });
  it("filters expiring records by actual latest expiring evidence rather than pending status",async()=>{
    const fleet=await create("fleet",{name:"Fleet due for renewal"});await policy("fleet");await approve(fleet);
    ops.sqlite.prepare("UPDATE ops_documents SET expires_on='2000-01-01' WHERE resource_id=?").run(fleet);
    const pending=await create("fleet",{name:"Unrelated pending fleet"});await success(await post(`/ops/resource/${pending}/status`,{version:version(pending),action:"submit",reason:"Waiting for evidence"}));
    const html=await(await request("/ops/reviews/fleet?status=expiring")).text();expect(html).toContain("Fleet due for renewal");expect(html).not.toContain("Unrelated pending fleet");
    expect(await(await request("/ops/reviews/driver?status=expiring")).text()).not.toContain("Fleet due for renewal");
    await success(await upload(fleet));expect(await(await request("/ops/reviews/fleet?status=expiring")).text()).not.toContain("Fleet due for renewal");
  });
  it("paginates documents and records independently while preserving kind and status",async()=>{
    for(let i=0;i<26;i++){
      const id=await create("fleet",{name:`Pagination fleet ${String(i).padStart(2,"0")}`});
      await success(await post(`/ops/resource/${id}/status`,{version:version(id),action:"submit",reason:"Pagination fixture"}));
      await success(await upload(id));
    }
    const first=await(await request("/ops/reviews/fleet")).text();expect(first).toContain("/ops/reviews/fleet?status=submitted&amp;document_page=1&amp;record_page=2");expect(first).toContain("/ops/reviews/fleet?status=submitted&amp;record_page=1&amp;document_page=2");
    const second=await(await request("/ops/reviews/fleet?record_page=2&document_page=1")).text();
    expect(second).toContain("/ops/reviews/fleet?status=submitted&amp;record_page=2&amp;document_page=2");
    const sections=second.match(/<section class="panel">[\s\S]*?<\/section>/g)!;
    expect(sections[0].match(/<tr>/g)).toHaveLength(2);expect(sections[1].match(/<tr>/g)).toHaveLength(26);
  });
  it("renders real empty metrics and reports order availability",async()=>{const response=await request("/");expect(response.status).toBe(200);const html=await response.text();expect(html).toContain("今天的运营工作台");expect(html).toContain("订单管理");expect(html).not.toContain("安全访问已建立");const data=await(await request("/api/admin/overview")).json();expect(data).toMatchObject({resources:[],pendingDocuments:0,liveOrdersEnabled:true,paymentsEnabled:false});expect((await request("/api/admin/orders")).status).toBe(403);expect((await request("/api/admin/payments")).status).toBe(403);});
  it("persists authorized preparation records without creating user identities",async()=>{const id=await create();expect(row(id).status).toBe("draft");expect(ops.sqlite.prepare("SELECT count(*) n FROM users").get()?.n).toBe(0);expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_events WHERE resource_id=?").get(id)?.n).toBe(1);expect(await(await request(`/ops/resource/${id}`)).text()).toContain("Example Test GmbH");});
  it("searches safely and escapes stored markup",async()=>{const id=await create("fleet",{name:'<script>alert("x")</script>'});const html=await(await request(`/ops/resource/${id}`)).text();expect(html).not.toContain('<script>alert("x")</script>');expect(html).toContain("&lt;script&gt;");expect((await request("/ops/resources/fleet?q=%27%20OR%201%3D1--")).status).toBe(200);});
  it("blocks anonymous and cross-origin business mutations",async()=>{await csrf();const res=await post("/ops/resources/fleet/create",{...common,name:"Blocked",legalName:"Blocked"},"https://moviloq.com");expect(res.status).toBe(403);expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_resources").get()?.n).toBe(0);jar.clear();expect((await request("/ops/resources/fleet")).status).toBe(303);expect((await request("/api/admin/overview")).status).toBe(401);});
  it("enforces reviewer and operations roles on POST, not just navigation",async()=>{const id=await create();signIn("reviewer");expect((await post(`/ops/resource/${id}/save`,{...common,name:"Changed",legalName:"Changed",version:version(id)})).status).toBe(403);expect((await request("/ops/configs")).status).toBe(403);expect((await request("/ops/staff")).status).toBe(403);signIn("operations");expect((await post(`/ops/resource/${id}/status`,{version:version(id),action:"approve",reason:"Bypass"})).status).toBe(403);expect((await post("/ops/config/not-a-real-id/publish",{reason:"Bypass"})).status).toBe(403);});
  it("requires authorization, a published local policy and valid reviewed evidence",async()=>{const id=await create();await success(await post(`/ops/resource/${id}/status`,{version:version(id),action:"submit",reason:"Submit fixture"}));expect((await post(`/ops/resource/${id}/status`,{version:version(id),action:"approve",reason:"Too early"})).status).toBe(422);await policy("fleet");await approve(id);expect(row(id).status).toBe("approved");});
  it("makes new document versions invalidate prior readiness and retains old evidence",async()=>{const id=await create();await policy("fleet");await approve(id);const old=lastDoc(id);await success(await upload(id));expect(row(id).status).toBe("submitted");expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_documents WHERE resource_id=?").get(id)?.n).toBe(2);expect((await post(`/ops/document/${old.id}/review`,{version:String(old.version),action:"needs_info",reason:"Stale file"})).status).toBe(422);const context=await reviewContext(ops.db,[row(id)]);expect(readiness({...row(id),status:"approved"},context.documents,context.configs,context.peers)).toContain("document_required:other");});
  it("records needs-info/rejection, then allows corrected resubmission",async()=>{const id=await create();await success(await upload(id));const doc=lastDoc(id);await success(await post(`/ops/document/${doc.id}/review`,{version:String(doc.version),action:"needs_info",reason:"Missing page"}));expect(ops.sqlite.prepare("SELECT status FROM ops_documents WHERE id=?").get(doc.id)?.status).toBe("needs_info");await success(await upload(id));expect(lastDoc(id).id).not.toBe(doc.id);});
  it("enforces expiry dynamically without relying on a scheduled cleanup",async()=>{const id=await create();await policy("fleet");await approve(id);ops.sqlite.prepare("UPDATE ops_documents SET expires_on='2000-01-01' WHERE resource_id=?").run(id);const context=await reviewContext(ops.db,[row(id)]);expect(readiness(row(id),context.documents,context.configs,context.peers)).toContain("document_expired:other");expect(await(await request("/api/admin/overview")).json()).toMatchObject({expiringDocuments:1});});
  it("keeps suspended records restricted after editing or uploading",async()=>{const id=await create();await policy("fleet");await approve(id);await success(await post(`/ops/resource/${id}/status`,{version:version(id),action:"suspend",reason:"Operational review"}));await success(await upload(id));expect(row(id).status).toBe("suspended");await success(await post(`/ops/resource/${id}/save`,{...common,name:"Updated",legalName:"Updated name",version:version(id)}));expect(row(id).status).toBe("suspended");});
  it("rejects stale forms and transaction races without partial writes or phantom audit events",async()=>{const id=await create();const old=version(id);await success(await post(`/ops/resource/${id}/save`,{...common,name:"First update",legalName:"Valid legal name",version:old}));const count=ops.sqlite.prepare("SELECT count(*) n FROM ops_events").get()?.n;expect((await post(`/ops/resource/${id}/save`,{...common,name:"Stale update",legalName:"Valid legal name",version:old})).status).toBe(409);expect(row(id).name).toBe("First update");expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_events").get()?.n).toBe(count);const rev=await revision(ops.db);ops.sqlite.exec("UPDATE ops_meta SET revision=revision+1");await expect(mutate(ops.db,rev,{id:"owner",role:"owner"},{action:"test",type:"fleet",id,reason:"Race"},[{sql:`UPDATE ops_resources SET name='Race bypass' WHERE id=? AND ${guard}`,values:[id]}])).rejects.toMatchObject({code:"VERSION_CONFLICT"});expect(row(id).name).toBe("First update");expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_events").get()?.n).toBe(count);});
  it("allows only compatible same-fleet ready driver/vehicle pairing and preserves history",async()=>{await policy("fleet");await policy("driver");await policy("vehicle:transporter");const fleet=await create();await approve(fleet);const driver=await create("driver",{fleet_id:fleet});const vehicle=await create("vehicle",{fleet_id:fleet});expect((await post(`/ops/resource/${vehicle}/pair`,{version:version(vehicle),driver_id:driver,reason:"Too early"})).status).toBe(422);await approve(driver);await approve(vehicle);await success(await post(`/ops/resource/${vehicle}/pair`,{version:version(vehicle),driver_id:driver,reason:"Compatible vehicle"}));expect(row(vehicle).driver_id).toBe(driver);expect((await post(`/ops/resource/${driver}/save`,{...common,name:"Driver",vehicleClasses:["transporter"],fleet_id:"",version:version(driver)})).status).toBe(422);await success(await post(`/ops/resource/${vehicle}/pair`,{version:version(vehicle),driver_id:"",reason:"End pairing"}));expect(row(vehicle).driver_id).toBeNull();expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_events WHERE action='vehicle.paired'").get()?.n).toBe(2);});
  it("rejects duplicate normalized vehicle registrations",async()=>{await create("vehicle",{registration:"F AB 123"});const response=await post("/ops/resources/vehicle/create",{...common,name:"Duplicate",vehicleClass:"transporter",registration:"f ab123",country:"DE",capacityKg:"1000",lengthCm:"320",widthCm:"140",heightCm:"180"});expect(response.status).toBe(409);expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_resources").get()?.n).toBe(1);});
  it("validates file signatures, size and privacy; audits authorized reads",async()=>{const id=await create();expect((await upload(id,new TextEncoder().encode("<script>alert(1)</script>"),"application/pdf")).status).toBe(422);expect((await upload(id,new Uint8Array(524289),"application/pdf")).status).toBe(422);await success(await upload(id));const doc=lastDoc(id);const file=await request(`/ops/document/${doc.id}/file`);expect(file.status).toBe(200);expect(file.headers.get("Content-Disposition")).toContain("attachment");expect(await file.text()).toContain("%PDF-");expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_events WHERE action='document.viewed'").get()?.n).toBe(1);jar.clear();expect((await request(`/ops/document/${doc.id}/file`)).status).toBe(303);});
  it("publishes versioned pricing, supports simulation and preserves old quote snapshots",async()=>{const oldId=await price(40);const sim=await post(`/ops/config/${oldId}/simulate`,{version:"1",distanceKm:"18",extraStops:"0",waitMinutes:"0"});expect(sim.status).toBe(200);expect(await sim.text()).toContain("EUR");await success(await post(`/ops/config/${oldId}/publish`,{version:"1",reason:"Publish first rate"}));const first=quoteWithConfig({vehicleId:"transporter",distanceKm:18,extraStops:0,waitMinutes:0,loadingHelp:false,helper:false,priority:false},await publishedConfigs(ops.db));expect(first.pricingVersion).toBe(oldId);const newId=await price(50);await success(await post(`/ops/config/${newId}/publish`,{version:"1",reason:"Publish updated rate"}));const next=quoteWithConfig({vehicleId:"transporter",distanceKm:18,extraStops:0,waitMinutes:0,loadingHelp:false,helper:false,priority:false},await publishedConfigs(ops.db));expect(next.pricingVersion).toBe(newId);expect(first.pricingRule?.baseNet).toBe(40);expect(next.net-first.net).toBe(10);expect((await post(`/ops/config/${oldId}/save`,{version:"2",reason:"Overwrite"})).status).toBe(409);});
  it("keeps future pricing inactive and restores old versions by copying",async()=>{const id=await price(45);await success(await post(`/ops/config/${id}/publish`,{version:"1",effective_at:new Date(Date.now()+86400000).toISOString().slice(0,16),reason:"Schedule future price"}));expect((await publishedConfigs(ops.db)).has("pricing:transporter")).toBe(false);const copy=await success(await post(`/ops/config/${id}/clone`,{version:"2",reason:"Restore as fresh draft"}));expect(copy).not.toContain(id);expect(ops.sqlite.prepare("SELECT count(*) n FROM ops_configs WHERE status='draft'").get()?.n).toBe(1);});
  it("links public quotes, draft snapshots and vehicle capacity to published rules",async()=>{const id=await price(37);await success(await post(`/ops/config/${id}/publish`,{version:"1",reason:"Publish for preview"}));const res=await publicApp.request("/api/quotes",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({vehicleId:"transporter",distanceKm:18})},{DB:ops.db});expect(res.status).toBe(200);expect(await res.json()).toMatchObject({quote:{pricingVersion:id}});
    const booking=blankBooking();booking.pickup.city="Frankfurt am Main";booking.dropoffs[0].city="Berlin";booking.cargo.description="Synthetic boxes";
    const saved=await publicApp.fetch(new Request("https://moviloq.com/api/drafts",{method:"POST",headers:{Origin:"https://moviloq.com","Content-Type":"application/json","Idempotency-Key":crypto.randomUUID()},body:JSON.stringify({booking})}),{DB:ops.db});expect(saved.status).toBe(201);const snapshot=await saved.json() as {draft:{estimate:{pricingVersion:string}}};expect(snapshot.draft.estimate.pricingVersion).toBe(id);
    const change=await success(await post("/ops/configs/create",{kind:"vehicle",scope:"transporter",title:"Small payload test",enabled:"on",capacityKg:"10",lengthCm:"100",widthCm:"100",heightCm:"100",reason:"Restrict capacity"}));const configId=change.split("/")[3].split("?")[0];await success(await post(`/ops/config/${configId}/publish`,{version:"1",reason:"Publish capacity"}));expect(configuredVehicles(await publishedConfigs(ops.db)).transporter.capacityKg).toBe(10);
    const rejected=await publicApp.fetch(new Request("https://moviloq.com/api/drafts",{method:"POST",headers:{Origin:"https://moviloq.com","Content-Type":"application/json","Idempotency-Key":crypto.randomUUID()},body:JSON.stringify({booking})}),{DB:ops.db});expect(rejected.status).toBe(422);expect(ops.sqlite.prepare("SELECT pricing_version FROM booking_drafts").get()?.pricing_version).toBe(id);
  });
  it("publishes plain-text bilingual content but never exposes draft content",async()=>{const location=await success(await post("/ops/configs/create",{kind:"content",scope:"test-help",title:"Test FAQ",enabled:"on",category:"faq",titleZh:"测试标题",titleEn:"Test title",bodyZh:"测试说明 <script>",bodyEn:"Example answer",reason:"Create sample FAQ"}));const id=location.split("/")[3].split("?")[0];expect(await(await publicApp.request("/api/content",undefined,{DB:ops.db})).json()).toEqual({items:[]});await success(await post(`/ops/config/${id}/publish`,{version:"1",reason:"Publish help"}));expect(await(await publicApp.request("/api/content",undefined,{DB:ops.db})).json()).toMatchObject({items:[{titleZh:"测试标题"}]});expect(await(await request(`/ops/config/${id}`)).text()).toContain("&lt;script&gt;");});
  it("creates restricted staff with hashes and forced password change; excludes secrets from audit",async()=>{const password="Independent test staff passphrase";await success(await post("/ops/staff/create",{email:"staff@example.test",role:"reviewer",password,reason:"Invite a reviewer"}));const user=auth.sqlite.prepare("SELECT * FROM admin_users WHERE username='staff@example.test'").get();expect(user?.role).toBe("reviewer");expect(user?.must_change_password).toBe(1);expect(verifyPassword(password,String(user?.password_hash))).toBe(true);const events=JSON.stringify(auth.sqlite.prepare("SELECT * FROM admin_staff_events").all());expect(events).not.toContain(password);expect(events).not.toContain(String(user?.password_hash));expect((await post("/ops/staff/create",{email:"bypass@example.test",role:"owner",password,reason:"Escalation"})).status).toBe(422);});
  it("revokes staff sessions on permission changes and protects the owner",async()=>{const raw="c".repeat(64);const at=Math.floor(Date.now()/1000);auth.sqlite.prepare("INSERT INTO admin_sessions(token_hash,user_id,credential_version,created_at,last_seen_at,expires_at) VALUES(?,'reviewer',1,?,?,?)").run(digest(raw),at,at,at+1000);await success(await post("/ops/staff/reviewer/update",{version:"1",role:"operations",status:"disabled",reason:"Remove access"}));expect(auth.sqlite.prepare("SELECT count(*) n FROM admin_sessions WHERE user_id='reviewer'").get()?.n).toBe(0);expect(auth.sqlite.prepare("SELECT status FROM admin_users WHERE id='reviewer'").get()?.status).toBe("disabled");expect((await post("/ops/staff/owner/update",{version:"1",role:"reviewer",status:"disabled",reason:"Remove owner"})).status).toBe(403);});
  it("switches the interface language without weakening authentication",async()=>{await success(await request("/ops/language/en"));expect(await(await request("/")).text()).toContain("Your operations workspace");expect((await request("/ops/language/other")).status).toBe(422);auth.sqlite.exec("UPDATE admin_users SET must_change_password=1 WHERE id='owner'");expect((await request("/ops/resources/fleet")).headers.get("location")).toBe("/password");});
});
