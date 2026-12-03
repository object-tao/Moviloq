import { z } from "zod";
import type { BookingInput } from "./booking";

export const orderStatuses = ["quoted","confirmed","open","awaiting_dispatch","awaiting_driver","awaiting_pickup","at_pickup","in_transit","delivered","cancelled"] as const;
export type OrderStatus = typeof orderStatuses[number];
export const orderStatusText = {
  quoted: {zh:"待确认报价",en:"Awaiting quote confirmation"},
  confirmed: {zh:"待发布",en:"Ready to publish"},
  open: {zh:"待接单",en:"Open for acceptance"},
  awaiting_dispatch: {zh:"待车队指派",en:"Awaiting fleet assignment"},
  awaiting_driver: {zh:"待司机确认",en:"Awaiting driver confirmation"},
  awaiting_pickup: {zh:"待提货",en:"Awaiting pickup"},
  at_pickup: {zh:"已到达取货点",en:"Arrived at pickup"},
  in_transit: {zh:"运输中",en:"In transit"},
  delivered: {zh:"已送达",en:"Delivered"},
  cancelled: {zh:"已取消",en:"Cancelled"},
} satisfies Record<OrderStatus,{zh:string;en:string}>;

export const orderActionText: Record<string,{zh:string;en:string}> = {
  quote:{zh:"发出正式报价",en:"Formal quote issued"}, confirm:{zh:"客户确认报价",en:"Customer confirmed quote"},
  publish:{zh:"发布订单",en:"Order published"}, accept:{zh:"承接订单",en:"Order accepted"},
  assign:{zh:"车队指派",en:"Fleet assignment"}, approve_assignment:{zh:"司机确认",en:"Driver confirmed"},
  decline:{zh:"司机退回指派",en:"Driver declined assignment"}, timeout:{zh:"指派超时",en:"Assignment expired"},
  arrive:{zh:"到达取货点",en:"Arrived at pickup"}, pickup:{zh:"完成提货",en:"Cargo picked up"},
  sign:{zh:"站点签收",en:"Stop signed for"}, issue:{zh:"报告异常",en:"Issue reported"},
  resolve:{zh:"处理异常",en:"Issue resolved"}, release:{zh:"退回待接单",en:"Returned to the order pool"},
  cancel:{zh:"取消订单",en:"Order cancelled"},
};
export const orderFormVersion = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const orderId = z.string().uuid();
export const orderCurrencies = ["EUR","USD"] as const;
export const shipmentTypes = ["ftl","ltl"] as const;
export const orderRoute = (booking: BookingInput) => [booking.pickup,...booking.dropoffs].map(({countryCode,city})=>({countryCode,city}));
export type OrderSummary = {
  id:string; requestId:string; reference:string; status:OrderStatus; version:number;
  amountMinor:number; currency:typeof orderCurrencies[number]; shipment:typeof shipmentTypes[number];
  route:ReturnType<typeof orderRoute>; windowStart:string; windowEnd:string; quoteExpiresAt:string;
  exception:boolean; updatedAt:string;
};
export type OrderProof = {id:string;stop_number:number;recipient:string;note:string;filename:string|null;created_at:string};
export type CustomerOrder = OrderSummary & {
  booking:BookingInput; terms:string; nextStop:number; carrierName:string|null;
  events:{action:string;status:OrderStatus;created_at:string}[]; proofs:OrderProof[];
};
