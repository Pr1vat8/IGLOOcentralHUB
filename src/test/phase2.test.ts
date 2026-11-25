import * as assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { WebSocket } from "ws";
import {
  StandaloneServerHandle,
  startStandaloneIglooServer,
} from "../standalone/dev-server";

describe("Phase 2: Web Interfaces, Browser Client Bundle & Standalone NodeCG Host", () => {
  let server: StandaloneServerHandle;

  before(async () => {
    server = await startStandaloneIglooServer(0);
  });

  after(async () => {
    await server.close();
  });

  it("serves all 4 broadcast web interfaces and the compiled browser bundle", async () => {
    const base = `http://127.0.0.1:${server.port}`;
    const endpoints = [
      "/bundles/igloo-central-hub/dashboard/operator-hub.html",
      "/bundles/igloo-central-hub/dashboard/observer-sender.html",
      "/bundles/igloo-central-hub/graphics/obs-receiver.html",
      "/bundles/igloo-central-hub/graphics/master-overlay.html",
      "/bundles/igloo-central-hub/client/igloo-client.bundle.js",
      "/healthz",
    ];

    for (const ep of endpoints) {
      const res = await fetch(`${base}${ep}`);
      assert.equal(res.status, 200, `Expected 200 OK for ${ep}`);
      const text = await res.text();
      assert.ok(text.length > 50, `Expected non-empty body for ${ep}`);
    }
  });

  it("synchronizes Replicants and messages across browsers via /igloo-nodecg-shim", async () => {
    const wsUrl = `ws://127.0.0.1:${server.port}/igloo-nodecg-shim`;
    const dashboardClient = new WebSocket(wsUrl);
    const overlayClient = new WebSocket(wsUrl);

    const overlayUpdates: any[] = [];
    overlayClient.on("message", (raw) => {
      overlayUpdates.push(JSON.parse(raw.toString()));
    });

    await Promise.all([
      new Promise<void>((r) => dashboardClient.once("open", () => r())),
      new Promise<void>((r) => overlayClient.once("open", () => r())),
    ]);

    await new Promise((r) => setTimeout(r, 40));
    assert.ok(
      overlayUpdates.some((u) => u.type === "replicant-init" && u.name === "matchState"),
      "Overlay client should receive initial matchState replicant"
    );

    // Dashboard triggers a game profile switch to MLBB
    dashboardClient.send(
      JSON.stringify({
        type: "send-message",
        messageName: "switchGameProfile",
        data: { profileId: "mlbb" },
      })
    );

    await new Promise((r) => setTimeout(r, 50));
    const mlbbUpdate = overlayUpdates.find(
      (u) =>
        u.type === "replicant-change" &&
        u.name === "activeGameState" &&
        u.value?.profileId === "mlbb"
    );
    assert.ok(mlbbUpdate, "Overlay client should receive live activeGameState change for MLBB");

    dashboardClient.close();
    overlayClient.close();
  });
});
