import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { formatStopLocation } from "../../shared/locations";
import { orderActionText, orderStatusText, type CustomerOrder, type OrderSummary } from "../../shared/transport-orders";
import { accountApi, accountWrite } from "../lib/customer-api";
import { useLanguage } from "../lib/i18n";
import { useSettings } from "../lib/settings";
import { CustomerError, CustomerHeading, CustomerLoading, errorCode, formatCustomerDate, formatCustomerVehicle, useAccountQuery } from "./CustomerArea";

const money = (order:OrderSummary) => `${order.currency} ${(order.amountMinor/100).toFixed(2)}`;
export function CustomerOrders() {
  const {language}=useLanguage(), {countries}=useSettings(), zh=language==="zh";
  const [params,setParams]=useSearchParams();
  const raw=Number(params.get("page")??1);
  const page=Number.isSafeInteger(raw)&&raw>0&&raw<=10000 ? raw : 1;
  const query=useAccountQuery<{orders:OrderSummary[];hasMore:boolean}>(`/orders?page=${page}`);
  return <>
    <CustomerHeading title={zh?"我的订单":"My orders"} />
    {query.error ? <CustomerError code={query.error} retry={query.reload}/> : !query.data ? <CustomerLoading/> :
      <section className="customer-panel">
        {query.data.orders.length ? <div className="customer-table-scroll"><table className="customer-table">
          <thead><tr><th>{zh?"订单编号":"Reference"}</th><th>{zh?"路线":"Route"}</th><th>{zh?"金额":"Amount"}</th><th>{zh?"状态":"Status"}</th></tr></thead>
          <tbody>{query.data.orders.map(order=><tr key={order.id}>
            <td data-label={zh?"订单编号":"Reference"}><Link to={`/account/orders/${order.id}`}>{order.reference}</Link></td>
            <td data-label={zh?"路线":"Route"}>{order.route.map(stop=>formatStopLocation(stop,language,countries)).join(" → ")}</td>
            <td data-label={zh?"金额":"Amount"}>{money(order)}</td><td data-label={zh?"状态":"Status"}>{orderStatusText[order.status][language]}</td>
          </tr>)}</tbody></table></div> : <p className="customer-empty">{zh?"正式报价与订单会显示在这里。":"Your formal quotes and orders will appear here."}</p>}
        <div className="customer-pagination">
          {page>1 && <button className="customer-text-button" onClick={()=>setParams({page:String(page-1)})}>{zh?"上一页":"Previous"}</button>}
          {query.data.hasMore && <button className="customer-text-button" onClick={()=>setParams({page:String(page+1)})}>{zh?"下一页":"Next"}</button>}
        </div>
      </section>}
  </>;
}

export function CustomerOrderDetail() {
  const {id=""}=useParams(), {language}=useLanguage(), {countries}=useSettings(), zh=language==="zh";
  const query=useAccountQuery<{order:CustomerOrder}>(`/orders/${encodeURIComponent(id)}`);
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  if(query.error)return <CustomerError code={query.error} retry={query.reload}/>;
  if(!query.data)return <CustomerLoading/>;
  const {order}=query.data;
  const {booking}=order;
  const expires=Date.parse(order.quoteExpiresAt)<=Date.now();
  async function confirm(){
    if(!window.confirm(zh?`确认 ${money(order)} 的正式运费及本页服务约定？`:`Confirm the freight charge of ${money(order)} and the terms on this page?`))return;
    setBusy(true);setError("");
    try{await accountApi(`/orders/${order.id}/confirm`,accountWrite("POST",{version:order.version}));query.reload();}
    catch(caught){setError(errorCode(caught));}
    finally{setBusy(false);}
  }
  return <>
    <Link className="customer-back" to="/account/orders">{zh?"← 我的订单":"← My orders"}</Link>
    <CustomerHeading title={order.reference} description={orderStatusText[order.status][language]}/>
    {error && <CustomerError code={error} retry={()=>{setError("");query.reload();}}/>}
    <section className="customer-panel"><header><h2>{zh?"运输与报价":"Transport and quote"}</h2></header>
      <dl className="customer-detail">
        <div><dt>{zh?"正式运费":"Freight charge"}</dt><dd>{money(order)}</dd></div>
        <div><dt>{zh?"服务约定":"Service terms"}</dt><dd>{order.terms}</dd></div>
        <div><dt>{zh?"运输时段":"Transport window"}</dt><dd>{formatCustomerDate(order.windowStart,language)} → {formatCustomerDate(order.windowEnd,language)}</dd></div>
        <div><dt>{zh?"运输类型":"Shipment"}</dt><dd>{order.shipment==="ftl"?(zh?"整车":"Full truckload"):(zh?"单票零担":"Single LTL shipment")}</dd></div>
        <div><dt>{zh?"货物与车型":"Cargo and vehicle"}</dt><dd>{booking.cargo.description} · {formatCustomerVehicle(booking.vehicleId,language)}</dd></div>
        {[booking.pickup,...booking.dropoffs].map((stop,i)=><div key={i}><dt>{i?(zh?`送达点 ${i}`:`Drop-off ${i}`):(zh?"提货点":"Pickup")}</dt>
          <dd>{formatStopLocation(stop,language,countries)}<small>{stop.contactName} · {stop.phone}</small></dd></div>)}
        <div><dt>{zh?"承运方":"Carrier"}</dt><dd>{order.carrierName??"—"}</dd></div>
        {order.status==="quoted" && <div><dt>{zh?"报价有效至":"Quote expires"}</dt><dd>{formatCustomerDate(order.quoteExpiresAt,language)}</dd></div>}
      </dl>
      {order.status==="quoted" && <div className="customer-form">
        {expires ? <CustomerError code="QUOTE_EXPIRED"/> : <button className="button customer-button" type="button" disabled={busy} onClick={()=>void confirm()}>{zh?"确认正式报价":"Confirm formal quote"}</button>}
      </div>}
    </section>
    <section className="customer-panel"><header><h2>{zh?"订单进度":"Order progress"}</h2></header>
      {order.exception && <p className="customer-empty">{zh?"运营正在跟进订单异常。":"Operations is reviewing an issue with this order."}</p>}
      <ol className="customer-thread">{order.events.map((event,i)=><li key={i}>
        <div><strong>{orderActionText[event.action]?.[language]??orderStatusText[event.status][language]}</strong><small>{formatCustomerDate(event.created_at,language)}</small></div>
        <p>{orderStatusText[event.status][language]}</p>
      </li>)}</ol>
    </section>
    {order.proofs.length>0 && <section className="customer-panel"><header><h2>{zh?"签收记录":"Delivery proof"}</h2></header>
      <ol className="customer-thread">{order.proofs.map(proof=><li key={proof.id}>
        <div><strong>{zh?`送达点 ${proof.stop_number}`:`Drop-off ${proof.stop_number}`}</strong><small>{formatCustomerDate(proof.created_at,language)}</small></div>
        <p>{proof.recipient} {proof.note}</p>
        {proof.filename && <a href={`/api/account/orders/${order.id}/proofs/${proof.id}`}>{proof.filename}</a>}
      </li>)}</ol></section>}
  </>;
}
