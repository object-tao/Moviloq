import { partnerOrigins, type PartnerKind } from "../shared/partner-domains";
import type { DraftBindings } from "./drafts";
import { partnerPortal } from "./partner-portals";

const portals = {
  driver: partnerPortal("driver", ""),
  fleet: partnerPortal("fleet", ""),
};
const hosts = new Map<string, PartnerKind>(
  Object.entries(partnerOrigins).map(([kind, origin]) => [new URL(origin).hostname, kind as PartnerKind]),
);

export function fetchPartner(request: Request, env: DraftBindings, context?: ExecutionContext) {
  const kind = hosts.get(new URL(request.url).hostname);
  if (!kind) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  return portals[kind].fetch(request, env, context);
}

export default { fetch: fetchPartner };
