export const partnerOrigins = {
  driver: "https://driver.moviloq.com",
  fleet: "https://fleet.moviloq.com",
} as const;

export type PartnerKind = keyof typeof partnerOrigins;

export function partnerEntry(kind: PartnerKind, hostname: string) {
  return hostname === "moviloq.com" || hostname === "www.moviloq.com"
    ? partnerOrigins[kind]
    : `/${kind}`;
}
