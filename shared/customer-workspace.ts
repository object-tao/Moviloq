import { z } from "zod";
import { createBookingSchema, quoteInput, stopAddressTypeSchema, type BookingInput, type BookingStop } from "./booking";
import type { QuoteEstimate } from "./pricing";

const text = (max: number) => z.string().trim().max(max);
const bounded = (max: number) => z.number().min(0).max(max);
export const draftStopSchema = z.object({
  countryCode: z.string().regex(/^(?:[A-Z]{2})?$/),
  city: text(80),
  addressType: stopAddressTypeSchema.optional(),
  address: text(240),
  contactName: text(80),
  phone: text(30),
  notes: text(400),
});

const bookingShape = createBookingSchema().shape;
export const accountDraftSchema = z.object({
  ...bookingShape,
  pickup: draftStopSchema,
  dropoffs: z.array(draftStopSchema).min(1).max(20),
  distanceKm: bounded(15000),
  cargo: z.object({
    ...bookingShape.cargo.shape,
    description: text(160),
    quantity: bounded(500).int(),
    totalWeightKg: bounded(44000),
    totalVolumeM3: bounded(500),
    lengthCm: bounded(2000),
    widthCm: bounded(400),
    heightCm: bounded(500),
  }),
});

export const profileSchema = z.object({
  displayName: text(80),
  phone: text(25).regex(/^(?:\+[1-9]\d{6,14})?$/),
  language: z.enum(["zh", "en"]),
});
export type CustomerProfile = z.infer<typeof profileSchema> & { email: string };
export type AccountDraft = {
  id: string; reference: string; version: number; booking: BookingInput;
  estimate: QuoteEstimate | null; createdAt: string; updatedAt: string;
};
export type CustomerAddress = { id: string; label: string; stop: BookingStop; version: number };

export function quoteRoute(booking: BookingInput) {
  return {
    ...quoteInput(booking),
    pickup: { countryCode: booking.pickup.countryCode, city: booking.pickup.city },
    dropoffs: booking.dropoffs.map(({ countryCode, city }) => ({ countryCode, city })),
  };
}
export type CustomerQuote = {
  id: string; route: ReturnType<typeof quoteRoute>; estimate: QuoteEstimate; createdAt: string;
};
export const requestStatuses = ["pending", "needs_info", "answered", "withdrawn"] as const;
export type RequestStatus = typeof requestStatuses[number];
export const requestStatusText = {
  pending: { zh: "待受理", en: "Awaiting review" },
  needs_info: { zh: "待补资料", en: "More information needed" },
  answered: { zh: "已回复", en: "Replied" },
  withdrawn: { zh: "已撤回", en: "Withdrawn" },
} satisfies Record<RequestStatus, Record<"zh" | "en", string>>;

export type TransportRequest = AccountDraft & { status: RequestStatus };
export type RequestEvent = {
  id: string; actor: "staff" | "customer"; status: RequestStatus; message: string; createdAt: string;
};
export type CustomerOverview = {
  drafts: number; awaitingReply: number; needsInfo: number; recentQuotes: number;
  latestRequests: TransportRequest[];
};
