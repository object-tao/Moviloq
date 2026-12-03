import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import { partnerOrigins } from "../shared/partner-domains.ts";

async function verifyPortal(kind, origin) {
  const get = (path) => fetch(origin + path, { redirect: "manual", signal: globalThis.AbortSignal.timeout(10000) });
  const [root, login, activate, css] = await Promise.all(["/", "/login", "/activate", "/styles.css"].map(get));
  assert.equal(root.status, 303, `${kind} workspace requires a session`);
  assert.equal(root.headers.get("location"), "/login");
  assert.equal(login.status, 200);
  assert.match(await login.text(), /action="\/login"/);
  assert.match(login.headers.get("cache-control") ?? "", /no-store/);
  const csrf = login.headers.getSetCookie().find(cookie => cookie.startsWith(`__Host-moviloq-${kind}-csrf=`));
  assert.match(csrf ?? "", /; Path=\//i);
  assert.match(csrf ?? "", /; Secure/i);
  assert.match(csrf ?? "", /; HttpOnly/i);
  assert.doesNotMatch(csrf ?? "", /; Domain=/i);
  assert.equal(activate.status, 200);
  assert.match(await activate.text(), /action="\/activate"/);
  assert.equal(css.status, 200);
  assert.match(css.headers.get("content-type") ?? "", /text\/css/);
}

for (let attempt = 1; ; attempt++) {
  try {
    await Promise.all(Object.entries(partnerOrigins).map(([kind, origin]) => verifyPortal(kind, origin)));
    console.log("Partner HTTPS, login, activation, asset routing and host-only cookies verified.");
    break;
  } catch (error) {
    if (attempt === 18) throw error;
    console.log(`Waiting for both partner domains (attempt ${attempt})`);
    await setTimeout(10000);
  }
}
