import { describe, expect, it } from "vitest";
import { app } from "./index";
import { fetchPartner } from "./partner";

describe("partner domain routing", () => {
  it("redirects old bookmarks on both public hosts while keeping the requested page", async () => {
    for (const hostname of ["moviloq.com", "www.moviloq.com"]) {
      const root = await app.request(`https://${hostname}/driver`,undefined,{ENVIRONMENT:"production"});
      expect(root.status).toBe(302);
      expect(root.headers.get("location")).toBe("https://driver.moviloq.com/");
      const list = await app.request(`https://${hostname}/fleet/drivers?page=2`,{method:"HEAD"},{ENVIRONMENT:"production"});
      expect(list.status).toBe(302);
      expect(list.headers.get("location")).toBe("https://fleet.moviloq.com/drivers?page=2");
    }
  });

  it("rejects legacy form submissions and unrecognized partner hostnames", async () => {
    const save = await app.request("https://moviloq.com/driver/save", {method:"POST",body:"example"}, {ENVIRONMENT:"production"});
    expect(save.status).toBe(405);
    expect(save.headers.has("location")).toBe(false);
    const unrelated = await fetchPartner(new Request("https://moviloq.com/login"), {ENVIRONMENT:"production"});
    expect(unrelated.status).toBe(404);
  });
});

describe("Moviloq API", () => {
  it("reports a healthy test environment", async () => {
    const response = await app.request(
      "/api/health",
      undefined,
      { ENVIRONMENT: "test" }
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      service: "moviloq",
      environment: "test"
    });
  });

  it("returns a validated itemised quote", async () => {
    const response = await app.request("/api/quotes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        vehicleId: "transporter",
        distanceKm: 18,
        extraStops: 1,
        loadingHelp: true,
        helper: false,
        waitMinutes: 0,
        priority: false
      })
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      quote: {
        currency: "EUR",
        kind: "estimate",
        breakdown: { stops: 4.5 }
      }
    });
  });

  it("rejects malformed quote requests", async () => {
    const response = await app.request("/api/quotes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ vehicleId: "spaceship", distanceKm: -1 })
    });

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      error: "INVALID_QUOTE_REQUEST"
    });
  });
});
