import { useState, type FormEvent } from "react";
import { blankStop, type BookingStop } from "../../shared/booking";
import type { CustomerAddress, CustomerProfile } from "../../shared/customer-workspace";
import { bookingCountry, formatStopLocation } from "../../shared/locations";
import { removeAccountRecord, saveCustomerAddress, saveCustomerProfile } from "../lib/customer-api";
import { useLanguage, type Language } from "../lib/i18n";
import { useSettings } from "../lib/settings";
import { CustomerError, CustomerHeading, CustomerLoading, errorCode, useAccountQuery } from "./CustomerArea";

export function CustomerAddressesPage() {
  const { language } = useLanguage();
  const zh = language === "zh";
  const { countries } = useSettings();
  const query = useAccountQuery<{ addresses: CustomerAddress[] }>("/addresses");
  const [editor, setEditor] = useState<CustomerAddress | "new">();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function remove(item: CustomerAddress) {
    if (!window.confirm(zh ? "删除这个常用地址？" : "Delete this saved address?")) return;
    setBusy(true); setError("");
    try {
      await removeAccountRecord("addresses", item);
      setEditor(undefined);
      query.reload();
    } catch (caught) { setError(errorCode(caught)); }
    finally { setBusy(false); }
  }

  return <>
    <CustomerHeading title={zh ? "地址簿" : "Address book"} description={zh ? "将常用地址带入询价的提货或送达点。" : "Use your saved addresses for pickup and drop-off."}
      action={<button className="button customer-button" onClick={() => setEditor("new")} disabled={Boolean(editor) || busy}>{zh ? "新增地址" : "Add address"}</button>} />
    {editor && <AddressForm key={editor === "new" ? editor : editor.id} existing={editor === "new" ? undefined : editor}
      onCancel={() => setEditor(undefined)} onSaved={() => { setEditor(undefined); query.reload(); }} />}
    {error && <CustomerError code={error} retry={query.reload} />}
    {query.error ? <CustomerError code={query.error} retry={query.reload} /> : !query.data ? <CustomerLoading /> :
      <section className="customer-panel">
        {!query.data.addresses.length ? <p className="customer-empty">{zh ? "暂无常用地址。" : "You haven’t added any addresses yet."}</p> :
          <ul className="customer-records">{query.data.addresses.map(item => <li key={item.id}>
            <div><strong>{item.label}</strong><span>{formatStopLocation(item.stop, language, countries)}</span>
              {[item.stop.contactName, item.stop.phone].some(Boolean) && <small>{[item.stop.contactName, item.stop.phone].filter(Boolean).join(" · ")}</small>}</div>
            <div className="customer-record-actions">
              <button className="customer-text-button" disabled={busy || Boolean(editor)} onClick={() => setEditor(item)}>{zh ? "编辑" : "Edit"}</button>
              <button className="customer-text-button customer-destructive" disabled={busy || Boolean(editor)} onClick={() => void remove(item)}>{zh ? "删除" : "Delete"}</button>
            </div>
          </li>)}</ul>}
      </section>}
  </>;
}

function AddressForm({ existing, onCancel, onSaved }: { existing?: CustomerAddress; onCancel: () => void; onSaved: () => void }) {
  const { language } = useLanguage();
  const zh = language === "zh";
  const { countries, ready } = useSettings();
  const [label, setLabel] = useState(existing?.label ?? "");
  const [stop, setStop] = useState<BookingStop>(existing?.stop ?? blankStop());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const country = bookingCountry(stop.countryCode, countries);
  function change(field: keyof BookingStop, value: string) {
    setStop(current => field === "countryCode" ? { ...current, countryCode: value, city: "" } : { ...current, [field]: value });
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try { await saveCustomerAddress(label, stop, existing); onSaved(); }
    catch (caught) { setError(errorCode(caught)); }
    finally { setBusy(false); }
  }
  return <section className="customer-panel">
    <header><h2>{existing ? (zh ? "编辑地址" : "Edit address") : (zh ? "新增地址" : "Add address")}</h2></header>
    <form className="customer-form" onSubmit={save}>
      <label>{zh ? "地址名称" : "Address label"}<input value={label} onChange={event => setLabel(event.target.value)} maxLength={60} required /></label>
      <div className="customer-form-grid">
        <label>{zh ? "国家" : "Country"}<select value={stop.countryCode} onChange={event => change("countryCode", event.target.value)} required>
          <option value="">{zh ? "请选择" : "Select"}</option>
          {countries.filter(item => item.enabled !== false || item.code === stop.countryCode).map(item =>
            <option key={item.code} value={item.code} disabled={item.enabled === false}>{item[language]}</option>)}
        </select></label>
        <label>{zh ? "城市" : "City"}<select value={stop.city} onChange={event => change("city", event.target.value)} disabled={!country || country.enabled === false} required>
          <option value="">{zh ? "请选择" : "Select"}</option>
          {country?.cities.filter(([id]) => id === stop.city || !country.disabledCities?.includes(id)).map(([id, cn, en]) =>
            <option key={id} value={id} disabled={country.disabledCities?.includes(id)}>{zh ? cn : en ?? id}</option>)}
        </select></label>
      </div>
      <label>{zh ? "详细地址" : "Street address"}<input value={stop.address} onChange={event => change("address", event.target.value)} maxLength={240} required /></label>
      <div className="customer-form-grid">
        <label>{zh ? "联系人（选填）" : "Contact name (optional)"}<input value={stop.contactName} maxLength={80} onChange={event => change("contactName", event.target.value)} /></label>
        <label>{zh ? "电话（选填）" : "Phone (optional)"}<input value={stop.phone} maxLength={30} type="tel" onChange={event => change("phone", event.target.value)} /></label>
      </div>
      <label>{zh ? "门禁与停车说明（选填）" : "Access or parking notes (optional)"}<textarea rows={2} maxLength={400} value={stop.notes} onChange={event => change("notes", event.target.value)} /></label>
      <div className="customer-record-actions">
        <button className="button customer-button" disabled={busy || !ready}>{zh ? "保存地址" : "Save address"}</button>
        <button type="button" className="customer-text-button" disabled={busy} onClick={onCancel}>{zh ? "取消" : "Cancel"}</button>
      </div>
      {error && <CustomerError code={error} />}
    </form>
  </section>;
}

export function CustomerProfilePage() {
  const zh = useLanguage().language === "zh";
  const query = useAccountQuery<{ profile: CustomerProfile }>("/profile");
  return <>
    <CustomerHeading title={zh ? "账户设置" : "Account settings"} />
    {query.error ? <CustomerError code={query.error} retry={query.reload} /> : !query.data ? <CustomerLoading /> : <ProfileForm profile={query.data.profile} />}
  </>;
}

function ProfileForm({ profile }: { profile: CustomerProfile }) {
  const { language, setLanguage } = useLanguage();
  const zh = language === "zh";
  const [name, setName] = useState(profile.displayName);
  const [phone, setPhone] = useState(profile.phone);
  const [preferred, setPreferred] = useState(profile.language);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  async function update(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(""); setSaved(false);
    try {
      const { profile: updated } = await saveCustomerProfile({ displayName: name, phone, language: preferred });
      setName(updated.displayName); setPhone(updated.phone); setLanguage(updated.language); setSaved(true);
    } catch (caught) { setError(errorCode(caught)); }
    finally { setBusy(false); }
  }
  return <section className="customer-panel"><header><h2>{zh ? "个人资料" : "Personal details"}</h2></header>
    <form className="customer-form" onSubmit={update}>
      <label>{zh ? "登录邮箱" : "Sign-in email"}<input readOnly value={profile.email} /></label>
      <div className="customer-form-grid">
        <label>{zh ? "显示名称" : "Display name"}<input value={name} maxLength={80} onChange={event => { setName(event.target.value); setSaved(false); }} /></label>
        <label>{zh ? "联系电话（含国际区号）" : "Contact phone (with country code)"}<input type="tel" value={phone} maxLength={25} placeholder="+491234567890" onChange={event => { setPhone(event.target.value); setSaved(false); }} /></label>
      </div>
      <label>{zh ? "首选语言" : "Preferred language"}<select value={preferred} onChange={event => { setPreferred(event.target.value as Language); setSaved(false); }}>
        <option value="zh">中文</option><option value="en">English</option>
      </select></label>
      <button className="button customer-button" disabled={busy}>{zh ? "保存资料" : "Save details"}</button>
      {saved && <p className="form-success" role="status">{zh ? "资料已保存。" : "Your details are saved."}</p>}
      {error && <CustomerError code={error} />}
    </form>
  </section>;
}
