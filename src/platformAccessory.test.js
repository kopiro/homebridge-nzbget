import assert from "node:assert/strict";
import test from "node:test";
import { NZBGetPlatformAccessory } from "../dist/platformAccessory.js";

function controls(client) {
  const handlers = {};
  const platform = {
    Service: { AccessoryInformation: "Info" },
    Characteristic: { On: "On", RotationSpeed: "RotationSpeed" },
    log: { debug() {} },
  };
  const accessory = {
    getService(name) {
      return {
        setCharacteristic() { return this; },
        getCharacteristic(key) {
          return handlers[name + "." + key] = {
            onGet(get) { this.get = get; return this; },
            onSet(set) { this.set = set; return this; },
          };
        },
      };
    },
  };
  const instance = new NZBGetPlatformAccessory(platform, accessory, {
    protocol: "http", host: "localhost", port: 6789, rateMultiplier: 2,
  });
  instance.ng = client;
  return handlers;
}

test("all five reads use one snapshot per accessory and per batch", async () => {
  let calls = 0;
  const client = {
    async status() {
      calls++;
      return { DownloadPaused: true, PostPaused: false, ScanPaused: true, DownloadLimit: 102400 };
    },
  };
  const first = controls(client);
  const second = controls(client);
  const read = () => Promise.all([
    first["Download.On"].get(),
    first["Post Processing.On"].get(),
    first["Speed Limit.On"].get(),
    first["Speed Limit.RotationSpeed"].get(),
    first["Scan.On"].get(),
  ]);

  const batch = read();
  await second["Download.On"].get();
  assert.deepEqual(await batch, [false, true, true, 50, false]);
  assert.equal(calls, 2);
  await read();
  assert.equal(calls, 3);
});

test("a write ends the read batch even before the next microtask", async () => {
  let paused = true;
  const download = controls({
    async status() { return { DownloadPaused: paused }; },
    resumedownload() { paused = false; },
  })["Download.On"];

  const before = download.get();
  download.set(true);
  assert.deepEqual(await Promise.all([before, download.get()]), [false, true]);
});

test("a stalled or rejected request cannot block later batches", async () => {
  let rejectFirst;
  let calls = 0;
  const download = controls({
    status() {
      if (++calls === 1) return new Promise((_, reject) => { rejectFirst = reject; });
      return Promise.resolve({ DownloadPaused: false });
    },
  })["Download.On"];

  const first = Promise.allSettled([download.get(), download.get()]);
  await Promise.resolve();
  const next = download.get();
  rejectFirst(new Error("offline"));
  assert.deepEqual((await first).map(r => r.status), ["rejected", "rejected"]);
  assert.equal(await next, true);
  assert.equal(calls, 2);
});
