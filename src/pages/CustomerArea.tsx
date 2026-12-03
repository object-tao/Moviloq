import { useEffect, useState, type ReactNode, type FormEvent } from "react";
import { Link, NavLink, Navigate, Outlet, useLocation, useParams, useSearchParams } from "react-router-dom";
import {
  requestStatusText, type AccountDraft, type CustomerOverview, type CustomerQuote, type RequestEvent, type TransportRequest,
} from "../../shared/customer-workspace";
import { formatStopLocation, type Country } from "../../shared/locations";
import { stopAddressTypeLabels, type BookingInput, type SavedDraft } from "../../shared/booking";
import type { QuoteEstimate, VehicleId } from "../../shared/pricing";
import { vehicles } from "../../shared/pricing";
import { ArrowIcon, ClockIcon, MenuIcon, PinIcon, RouteIcon, TruckIcon } from "../components/Icons";
import { Logo } from "../components/Logo";
import { ApiError, listDrafts } from "../lib/api";
import { accountApi, customerRequestAction, importBrowserDraft, removeAccountRecord } from "../lib/customer-api";
import { useCustomerSession } from "../lib/customer-session";
import { formatCurrency } from "../lib/format";
import { useLanguage, type Language } from "../lib/i18n";
import { useSettings } from "../lib/settings";
import { orderStatusText, type OrderSummary } from "../../shared/transport-orders";

const navigation = [
  ["", "工作台", "Overview", RouteIcon],
  ["/new", "新建询价", "New enquiry", TruckIcon],
  ["/drafts", "我的草稿", "My drafts", ClockIcon],
  ["/quotes", "报价记录", "Quote history", RouteIcon],
  ["/requests", "运输需求", "Transport requests", TruckIcon],
  ["/orders", "我的订单", "My orders", TruckIcon],
  ["/addresses", "地址簿", "Address book", PinIcon],
  ["/profile", "账户设置", "Account settings", null],
] as const;

export function CustomerLayout() {
  const { language, setLanguage } = useLanguage();
  const zh = language === "zh";
  const session = useCustomerSession();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (session.status === "loading") return <p className="customer-gate" role="status">{zh ? "正在读取会话…" : "Loading your session…"}</p>;
  if (session.status === "error") return <p className="customer-gate" role="alert">{zh ? "暂时无法读取会话。" : "Could not load your session."} <Link to="/login">{zh ? "前往登录" : "Go to sign-in"}</Link></p>;
  if (session.status !== "signed-in") return <Navigate to="/login" replace />;

  async function logout() {
    setBusy(true);
    try { await session.logout(); }
    catch { setError("REQUEST_FAILED"); }
    finally { setBusy(false); }
  }
  const active = navigation.find(([path]) => path && (location.pathname === "/account" + path || location.pathname.startsWith("/account" + path + "/"))) ?? navigation[0];
  return <div className="customer-shell">
    <aside className="customer-sidebar">
      <div className="customer-brand">
        <Logo inverse />
        <button className="customer-menu-toggle" type="button" onClick={() => setMenuOpen(!menuOpen)}
          aria-controls="customer-nav" aria-expanded={menuOpen} aria-label={zh ? "客户菜单" : "Customer menu"}><MenuIcon /></button>
      </div>
      <nav id="customer-nav" className={menuOpen ? "customer-nav open" : "customer-nav"} aria-label={zh ? "客户中心导航" : "Customer navigation"}>
        {navigation.map(([path, cn, en, Icon]) => <NavLink key={path} to={"/account" + path} end={!path} onClick={() => setMenuOpen(false)}>
          {Icon && <Icon size={18} />}{zh ? cn : en}
        </NavLink>)}
      </nav>
      <Link className="customer-site-link" to="/">{zh ? "返回官网" : "Back to website"} <ArrowIcon size={15} /></Link>
    </aside>
    <div className="customer-main">
      <header className="customer-topbar">
        <div><strong>{zh ? "客户中心" : "Customer centre"}</strong><span> / {zh ? active[1] : active[2]}</span></div>
        <div className="customer-controls">
          <Link to="/help">{zh ? "帮助" : "Help"}</Link>
          <select aria-label={zh ? "语言" : "Language"} value={language} onChange={e => setLanguage(e.target.value as Language)}>
            <option value="zh">中文</option><option value="en">English</option>
          </select>
          <button type="button" className="customer-text-button" onClick={() => void logout()} disabled={busy}>{zh ? "退出" : "Sign out"}</button>
        </div>
      </header>
      <main className="customer-content">
        {error && <CustomerError code={error} />}
        <Outlet />
      </main>
    </div>
  </div>;
}

export function useAccountQuery<T>(path: string) {
  const [revision, setRevision] = useState(0);
  const key = `${path}:${revision}`;
  const [result, setResult] = useState<{ key: string; data?: T; error?: string }>();
  useEffect(() => {
    let active = true;
    accountApi<T>(path).then(data => { if (active) setResult({ key, data }); })
      .catch(error => { if (active) setResult({ key, error: errorCode(error) }); });
    return () => { active = false; };
  }, [path, key]);
  return { data: result?.key === key ? result.data : undefined, error: result?.key === key ? result.error : undefined,
    reload: () => setRevision(value => value + 1) };
}

export const errorCode = (error: unknown) => error instanceof ApiError ? error.code : "REQUEST_FAILED";
export function CustomerError({ code, retry }: { code: string; retry?: () => void }) {
  const zh = useLanguage().language === "zh";
  const messages: Record<string, string> = {
    AUTHENTICATION_REQUIRED: zh ? "登录已过期，请重新登录。" : "Your session expired. Sign in again.",
    VERSION_CONFLICT: zh ? "记录已更新，请刷新后再操作。" : "This record changed. Refresh and try again.",
    QUOTE_EXPIRED: zh ? "正式报价已过期，请联系运营更新报价。" : "The formal quote expired. Ask operations for an updated quote.",
    NOT_FOUND: zh ? "找不到这条记录。" : "This record could not be found.",
    INVALID_INPUT: zh ? "请检查填写内容和地区选择。" : "Check the details and location you entered.",
    ADDRESS_LIMIT_REACHED: zh ? "地址簿最多保存 50 个地址。" : "Your address book can hold up to 50 addresses.",
    DRAFT_LIMIT_REACHED: zh ? "账号最多保存 100 份草稿。" : "Your account can hold up to 100 drafts.",
    RATE_LIMITED: zh ? "操作过于频繁，请稍后再试。" : "Too many requests. Please try again shortly.",
  };
  return <div className="form-alert" role="alert">{messages[code] ?? (zh ? "暂时无法完成，请稍后再试。" : "Something went wrong. Please try again.")}
    {" "}{code === "AUTHENTICATION_REQUIRED" ? <a href="/login">{zh ? "重新登录" : "Sign in"}</a> : retry && <button className="customer-text-button" onClick={retry}>{zh ? "刷新" : "Refresh"}</button>}
  </div>;
}
export function CustomerLoading() {
  return <p className="customer-empty" role="status">{useLanguage().language === "zh" ? "正在加载…" : "Loading…"}</p>;
}
export function CustomerHeading({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return <div className="customer-heading"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{action}</div>;
}
export function NewEnquiry() {
  const zh = useLanguage().language === "zh";
  return <Link className="button customer-button" to="/account/new">{zh ? "新建询价" : "New enquiry"} <ArrowIcon size={17} /></Link>;
}
export function formatCustomerDate(value: string, language: Language) {
  return new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : "en-GB", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}
const localVehicle = {
  bike: ["自行车", "Bike"], "cargo-bike": ["货运自行车", "Cargo bike"], car: ["轿车", "Car"],
  caddy: ["小型厢式车", "Caddy"], transporter: ["厢式货车", "Transporter"], "xl-transporter": ["加长厢式货车", "XL Transporter"],
} as const;
export function formatCustomerVehicle(id: VehicleId, language: Language) {
  return (language === "zh" ? vehicles[id]?.nameZh : vehicles[id]?.nameEn) ??
    localVehicle[id as keyof typeof localVehicle]?.[language === "zh" ? 0 : 1] ?? id;
}
type Route = Pick<BookingInput, "vehicleId"> & {
  pickup: { countryCode: string; city: string }; dropoffs: { countryCode: string; city: string }[];
};
function routeText(route: Route, language: Language, countries: readonly Country[]) {
  return [route.pickup, ...route.dropoffs].map(({ countryCode, city }) =>
    formatStopLocation({ countryCode, city }, language, countries)).filter(Boolean).join(" → ");
}
function QuoteAmount({ estimate }: { estimate: QuoteEstimate | null }) {
  const { language } = useLanguage();
  if (!estimate) return <span className="customer-muted">—</span>;
  const zh = language === "zh";
  return <span className="customer-amount"><strong>{formatCurrency(estimate.total, estimate.currency, language)}</strong>
    <small>{estimate.currency} · {estimate.quoteMode === "fixed-route" ? (zh ? "固定线路价" : "Fixed route rate") : (zh ? "仅供系统测试" : "System test only")}</small></span>;
}
function Status({ status }: { status: TransportRequest["status"] }) {
  return <span className={`customer-status ${status}`}>{requestStatusText[status][useLanguage().language]}</span>;
}

function RequestTable({ requests }: { requests: TransportRequest[] }) {
  const { language } = useLanguage();
  const { countries } = useSettings();
  const zh = language === "zh";
  if (!requests.length) return <div className="customer-empty"><p>{zh ? "暂无运输需求。" : "You haven’t submitted a transport request yet."}</p><NewEnquiry /></div>;
  return <div className="customer-table-scroll"><table className="customer-table">
    <thead><tr><th>{zh ? "需求编号" : "Reference"}</th><th>{zh ? "路线与车型" : "Route and vehicle"}</th><th>{zh ? "状态" : "Status"}</th><th>{zh ? "最近更新" : "Updated"}</th></tr></thead>
    <tbody>{requests.map(item => <tr key={item.id}>
      <td data-label={zh ? "需求编号" : "Reference"}><Link to={`/account/requests/${item.id}`}>{item.reference}</Link></td>
      <td data-label={zh ? "路线与车型" : "Route and vehicle"}><div>{routeText(item.booking, language, countries)}<small>{formatCustomerVehicle(item.booking.vehicleId, language)}</small></div></td>
      <td data-label={zh ? "状态" : "Status"}><Status status={item.status} /></td>
      <td data-label={zh ? "最近更新" : "Updated"}>{formatCustomerDate(item.updatedAt, language)}</td>
    </tr>)}</tbody>
  </table></div>;
}
export function CustomerOverviewPage() {
  const zh = useLanguage().language === "zh";
  const query = useAccountQuery<{ overview: CustomerOverview }>("/overview");
  const overview = query.data?.overview;
  return <>
    <div className="customer-welcome">
      <CustomerHeading title={zh ? "运输工作台" : "Transport overview"}
        description={zh ? "查询线路价格，保存运输资料，跟进运营回复。" : "Check route prices, save transport details and follow replies."} action={<NewEnquiry />} />
    </div>
    {query.error ? <CustomerError code={query.error} retry={query.reload} /> : !overview ? <CustomerLoading /> : <>
      <div className="customer-metrics">
        {[
          [zh ? "已保存草稿" : "Saved drafts", overview.drafts, "/account/drafts"],
          [zh ? "待运营受理" : "Awaiting review", overview.awaitingReply, "/account/requests"],
          [zh ? "待补资料" : "More information needed", overview.needsInfo, "/account/requests"],
          [zh ? "近 30 天报价" : "Quotes in the past 30 days", overview.recentQuotes, "/account/quotes"],
        ].map(([title, amount, url]) => <Link to={String(url)} key={title} className="customer-metric"><span>{title}</span><strong>{amount}</strong><ArrowIcon size={18} /></Link>)}
      </div>
      <section className="customer-panel"><header><h2>{zh ? "近期运输需求" : "Recent transport requests"}</h2>
        <Link to="/account/requests">{zh ? "查看全部" : "View all"} <ArrowIcon size={14} /></Link></header>
        <RequestTable requests={overview.latestRequests} />
      </section>
    </>}
  </>;
}

function usePage() {
  const [params, setParams] = useSearchParams();
  const value = Number(params.get("page") ?? 1);
  const page = Number.isInteger(value) && value >= 1 && value <= 10000 ? value : 1;
  return { page, change: (next: number) => setParams({ page: String(next) }) };
}
function CustomerPagination({ page, change, hasMore }: { page: number; change: (page: number) => void; hasMore: boolean }) {
  const zh = useLanguage().language === "zh";
  if (page === 1 && !hasMore) return null;
  return <div className="customer-pagination">
    <button disabled={page === 1} onClick={() => change(page - 1)}>{zh ? "上一页" : "Previous"}</button>
    <span>{zh ? `第 ${page} 页` : `Page ${page}`}</span>
    <button disabled={!hasMore || page === 10000} onClick={() => change(page + 1)}>{zh ? "下一页" : "Next"}</button>
  </div>;
}
export function CustomerQuotesPage() {
  const { language } = useLanguage();
  const { countries } = useSettings();
  const zh = language === "zh";
  const pager = usePage();
  const query = useAccountQuery<{ quotes: CustomerQuote[]; hasMore: boolean }>(`/quotes?page=${pager.page}`);
  return <>
    <CustomerHeading title={zh ? "报价记录" : "Quote history"} description={zh ? "查看每次计算时的金额和币种。" : "See the amount and currency recorded for each estimate."} action={<NewEnquiry />} />
    {query.error ? <CustomerError code={query.error} retry={query.reload} /> : !query.data ? <CustomerLoading /> :
      <section className="customer-panel">
        {query.data.quotes.length ? <div className="customer-table-scroll"><table className="customer-table">
          <thead><tr><th>{zh ? "线路" : "Route"}</th><th>{zh ? "车型" : "Vehicle"}</th><th>{zh ? "报价" : "Estimate"}</th><th>{zh ? "估价时间" : "Estimated at"}</th></tr></thead>
          <tbody>{query.data.quotes.map(item => <tr key={item.id}>
            <td data-label={zh ? "线路" : "Route"}>{routeText(item.route, language, countries)}</td>
            <td data-label={zh ? "车型" : "Vehicle"}>{formatCustomerVehicle(item.route.vehicleId, language)}</td>
            <td data-label={zh ? "报价" : "Estimate"}><QuoteAmount estimate={item.estimate} /></td>
            <td data-label={zh ? "估价时间" : "Estimated at"}>{formatCustomerDate(item.createdAt, language)}</td>
          </tr>)}</tbody>
        </table></div> : <p className="customer-empty">{zh ? "这一页暂无报价记录。" : "There are no estimates on this page."}</p>}
        <CustomerPagination {...pager} hasMore={query.data.hasMore} />
      </section>}
  </>;
}
export function CustomerRequestsPage() {
  const zh = useLanguage().language === "zh";
  const pager = usePage();
  const query = useAccountQuery<{ requests: TransportRequest[]; hasMore: boolean }>(`/requests?page=${pager.page}`);
  return <>
    <CustomerHeading title={zh ? "我的运输需求" : "My transport requests"} description={zh ? "查看受理状态，阅读运营回复，按需补充资料。" : "Check progress, read replies and send additional information."} action={<NewEnquiry />} />
    {query.error ? <CustomerError code={query.error} retry={query.reload} /> : !query.data ? <CustomerLoading /> :
      <section className="customer-panel"><RequestTable requests={query.data.requests} /><CustomerPagination {...pager} hasMore={query.data.hasMore} /></section>}
  </>;
}

export function CustomerRequestDetail() {
  const { id } = useParams();
  const { language } = useLanguage();
  const { countries } = useSettings();
  const zh = language === "zh";
  const query = useAccountQuery<{ request: TransportRequest; events: RequestEvent[]; order: OrderSummary | null }>(`/requests/${encodeURIComponent(id ?? "")}`);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function act(item: TransportRequest, action: "reply" | "withdraw") {
    if (action === "withdraw" && !window.confirm(zh ? "确定撤回这条运输需求？" : "Withdraw this transport request?")) return;
    setBusy(true); setError("");
    try { await customerRequestAction(item.id, item.version, action, message); setMessage(""); query.reload(); }
    catch (caught) { setError(errorCode(caught)); }
    finally { setBusy(false); }
  }
  if (query.error) return <CustomerError code={query.error} retry={query.reload} />;
  if (!query.data) return <CustomerLoading />;
  const { request: item, events, order } = query.data;
  const { booking } = item;
  return <>
    <Link className="customer-back" to="/account/requests">{zh ? "← 返回运输需求" : "← Back to requests"}</Link>
    <CustomerHeading title={item.reference} description={formatCustomerDate(item.createdAt, language)} action={<Status status={item.status} />} />
    {order && <section className="customer-panel"><header><h2>{zh ? "正式报价与订单" : "Formal quote and order"}</h2>
      <Link className="button customer-button" to={`/account/orders/${order.id}`}>{orderStatusText[order.status][language]} →</Link></header></section>}
    <section className="customer-panel">
      <header><h2>{zh ? "运输资料" : "Transport details"}</h2></header>
      <dl className="customer-detail">
        {[booking.pickup, ...booking.dropoffs].map((stop, index) => <div key={index}><dt>{index ? (zh ? `送达点 ${index}` : `Drop-off ${index}`) : (zh ? "提货点" : "Pickup")}</dt>
          <dd>{formatStopLocation(stop, language, countries)}
            {stop.addressType && <small>{stopAddressTypeLabels[stop.addressType][language]}</small>}
            {(stop.contactName || stop.phone) && <small>{[stop.contactName, stop.phone].filter(Boolean).join(" · ")}</small>}
          </dd></div>)}
        <div><dt>{zh ? "车型" : "Vehicle"}</dt><dd>{formatCustomerVehicle(booking.vehicleId, language)} · {booking.distanceKm} km</dd></div>
        <div><dt>{zh ? "货物" : "Cargo"}</dt><dd>
          {booking.cargo.description} · {booking.cargo.totalWeightKg} kg · {booking.cargo.totalVolumeM3} m³
          {booking.cargo.fragile && <small>{zh ? "包含易碎物品" : "Fragile goods"}</small>}
          {booking.cargo.hazardous && <small>{zh ? "危险品" : "Hazardous goods"}</small>}
        </dd></div>
        <div><dt>{zh ? "预约时间" : "Pickup time"}</dt><dd>{booking.scheduledAt ? formatCustomerDate(booking.scheduledAt, language) : (zh ? "尽快安排" : "As soon as available")}</dd></div>
        <div><dt>{zh ? "提交时的估价" : "Estimate at submission"}</dt><dd><QuoteAmount estimate={item.estimate} /></dd></div>
        {booking.notes && <div><dt>{zh ? "其他说明" : "Notes"}</dt><dd>{booking.notes}</dd></div>}
      </dl>
    </section>
    <section className="customer-panel">
      <header><h2>{zh ? "往来消息" : "Conversation"}</h2></header>
      {!events.length && <p className="customer-empty">{zh ? "运营回复会显示在这里。" : "Replies from operations will appear here."}</p>}
      {events.length > 0 && <ol className="customer-thread">{events.map(event => <li key={event.id}>
        <div><strong>{event.actor === "staff" ? (zh ? "Moviloq 运营" : "Moviloq Operations") : (zh ? "你" : "You")}</strong><small>{formatCustomerDate(event.createdAt, language)}</small></div>
        <p>{event.message || requestStatusText[event.status][language]}</p>
      </li>)}</ol>}
      {item.status === "needs_info" && <form className="customer-form" onSubmit={(event: FormEvent) => { event.preventDefault(); void act(item, "reply"); }}>
        <label>{zh ? "补充资料" : "Additional information"}<textarea value={message} onChange={event => setMessage(event.target.value)} maxLength={2000} rows={4} required /></label>
        <button className="button customer-button" disabled={busy || !message.trim()}>{zh ? "提交补充资料" : "Send information"}</button>
      </form>}
    </section>
    {error && <CustomerError code={error} retry={query.reload} />}
    {item.status !== "withdrawn" && (!order || ["quoted","cancelled"].includes(order.status)) && <button type="button" className="customer-text-button customer-destructive" disabled={busy} onClick={() => void act(item, "withdraw")}>{zh ? "撤回运输需求" : "Withdraw request"}</button>}
  </>;
}

export function CustomerDraftsPage() {
  const { language } = useLanguage();
  const { countries } = useSettings();
  const zh = language === "zh";
  const query = useAccountQuery<{ drafts: AccountDraft[] }>("/drafts");
  const [legacy, setLegacy] = useState<SavedDraft[]>([]);
  const [legacyError, setLegacyError] = useState("");
  const [imported, setImported] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    listDrafts().then(({ drafts }) => { if (active) setLegacy(drafts); })
      .catch(caught => { if (active) setLegacyError(errorCode(caught)); });
    return () => { active = false; };
  }, []);
  async function update(mode: "remove" | "import", draft: AccountDraft | SavedDraft) {
    const prompt = mode === "remove" ? (zh ? "删除这份草稿？" : "Delete this draft?")
      : (zh ? "将这份浏览器草稿复制到当前客户账号？" : "Copy this browser draft into your customer account?");
    if (!window.confirm(prompt)) return;
    setBusy(true); setError("");
    try {
      if (mode === "remove") await removeAccountRecord("drafts", draft);
      else {
        await importBrowserDraft(draft.id);
        setImported(rows => [...rows, draft.id]);
      }
      query.reload();
    } catch (caught) { setError(errorCode(caught)); }
    finally { setBusy(false); }
  }
  return <>
    <CustomerHeading title={zh ? "我的草稿" : "My drafts"} description={zh ? "在任意设备登录同一账号，继续填写运输资料。" : "Sign in on another device to continue your saved enquiries."} action={<NewEnquiry />} />
    {error && <CustomerError code={error} retry={query.reload} />}
    {query.error ? <CustomerError code={query.error} retry={query.reload} /> : !query.data ? <CustomerLoading /> :
      <section className="customer-panel">
        {!query.data.drafts.length ? <p className="customer-empty">{zh ? "这个账号还没有草稿。" : "There are no drafts in your account yet."}</p> :
          <ul className="customer-records">{query.data.drafts.map(draft => <li key={draft.id}>
            <div><strong>{draft.booking.cargo.description || (zh ? "未命名草稿" : "Untitled draft")}</strong>
              <span>{routeText(draft.booking, language, countries) || draft.reference}</span><small>{formatCustomerDate(draft.updatedAt, language)}</small></div>
            <div className="customer-record-actions">
              <Link to={`/account/new?draft=${draft.id}`}>{zh ? "继续填写" : "Continue"}</Link>
              <button type="button" className="customer-text-button customer-destructive" disabled={busy} onClick={() => void update("remove", draft)}>{zh ? "删除" : "Delete"}</button>
            </div>
          </li>)}</ul>}
      </section>}
    {(legacy.length > 0 || legacyError) && <section className="customer-panel">
      <header><h2>{zh ? "此浏览器的旧草稿" : "Drafts from this browser"}</h2></header>
      <p className="customer-panel-note">{zh ? "选择要复制到账号的草稿。" : "Choose drafts to copy to your account."}</p>
      {legacyError && <CustomerError code={legacyError} />}
      <ul className="customer-records">{legacy.map(draft => <li key={draft.id}>
        <div><strong>{draft.booking.cargo.description || draft.reference}</strong><span>{routeText(draft.booking, language, countries)}</span></div>
        <button className="customer-text-button" disabled={busy || imported.includes(draft.id)} onClick={() => void update("import", draft)}>
          {imported.includes(draft.id) ? (zh ? "已导入" : "Imported") : (zh ? "导入该草稿" : "Import draft")}
        </button>
      </li>)}</ul>
    </section>}
  </>;
}
