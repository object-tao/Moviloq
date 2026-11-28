import type { BookingInput, BookingStop } from "../../shared/booking";
import type { AccountDraft, CustomerAddress, CustomerProfile, CustomerQuote, TransportRequest } from "../../shared/customer-workspace";
import { jsonRequest } from "./api";

export function accountApi<T>(path: string, options?: RequestInit) {
  return jsonRequest<T>(`/api/account${path}`, options);
}

export const accountWrite = (method: "POST" | "PUT", data: unknown): RequestInit => ({
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
});

export const accountDraft = (id: string) => accountApi<{ draft: AccountDraft }>(`/drafts/${encodeURIComponent(id)}`);
export const storeAccountDraft = (booking: BookingInput, quoteId: string | undefined, key: string, existing?: { id: string; version: number }) =>
  accountApi<{ draft: AccountDraft }>(existing ? `/drafts/${encodeURIComponent(existing.id)}` : "/drafts",
    accountWrite(existing ? "PUT" : "POST", { booking, quoteId, key, version: existing?.version }));
export const removeAccountRecord = (kind: "drafts" | "addresses", record: { id: string; version: number }) =>
  accountApi<void>(`/${kind}/${encodeURIComponent(record.id)}`, {
    method: "DELETE", headers: { "If-Match": String(record.version) },
  });
export const importBrowserDraft = (id: string) =>
  accountApi<{ draft: AccountDraft }>("/drafts/import", accountWrite("POST", { id }));
export const calculateAccountQuote = (booking: BookingInput) =>
  accountApi<{ quote: CustomerQuote }>("/quotes", accountWrite("POST", { booking }));
export const submitCustomerRequest = (booking: BookingInput, quoteId: string | undefined, key: string, draftId?: string) =>
  accountApi<{ request: TransportRequest }>("/requests", accountWrite("POST", { booking, quoteId, draftId, key }));
export const customerRequestAction = (id: string, version: number, action: "reply" | "withdraw", message = "") =>
  accountApi<void>(`/requests/${encodeURIComponent(id)}/actions`, accountWrite("POST", { action, version, message }));
export const saveCustomerAddress = (label: string, stop: BookingStop, existing?: CustomerAddress) =>
  accountApi<{ address: CustomerAddress }>(existing ? `/addresses/${encodeURIComponent(existing.id)}` : "/addresses",
    accountWrite(existing ? "PUT" : "POST", { label, stop, version: existing?.version }));
export const saveCustomerProfile = (profile: Omit<CustomerProfile, "email">) =>
  accountApi<{ profile: CustomerProfile }>("/profile", accountWrite("PUT", profile));
