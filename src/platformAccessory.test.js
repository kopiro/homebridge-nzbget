import assert from "node:assert/strict";
import test from "node:test";
import { NZBGetPlatformAccessory } from "../dist/platformAccessory.js";

class HapStatusError extends Error {
  constructor(status) {
    super();
    this.hapStatus = status;
  }
}

function controls(client) {
  const handlers = {};
  const platform = {
    Service: { AccessoryInformation: "Info" },
    Characteristic: { On: "On", RotationSpeed: "RotationSpeed" },
    log: { debug() {} },
    api: { hap: { HapStatusError, HAPStatus: { SERVICE_COMMUNICATION_FAILURE: -70402 } } },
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
    async resumedownload() { paused = false; return true; },
  })["Download.On"];

  const before = download.get();
  const write = download.set(true);
  assert.deepEqual(await Promise.all([before, download.get()]), [false, true]);
  await write;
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

const commands = [
  ["Download.On", false, "pausedownload", []],
  ["Download.On", true, "resumedownload", []],
  ["Post Processing.On", false, "pausepost", []],
  ["Post Processing.On", true, "resumepost", []],
  ["Scan.On", false, "pausescan", []],
  ["Scan.On", true, "resumescan", []],
  ["Speed Limit.On", false, "rate", [0]],
  ["Speed Limit.On", true, "rate", [100]],
  ["Speed Limit.RotationSpeed", 0, "rate", [0]],
  ["Speed Limit.RotationSpeed", 12.75, "rate", [25]],
];

for (const [key, value, method, args] of commands) {
  test(key + " awaits " + method + " for " + value, async () => {
    let finish;
    const calls = [];
    const client = {
      [method](...params) {
        calls.push(params);
        return new Promise(resolve => { finish = resolve; });
      },
    };
    const handler = controls(client)[key];
    const pending = handler.set(value);
    assert.deepEqual(calls, [args]);
    assert.equal(await Promise.race([pending, Promise.resolve("pending")]), "pending");
    finish(true);
    assert.equal(await pending, undefined);

    const failure = { name: "Error", hapStatus: -70402 };
    client[method] = async () => false;
    await assert.rejects(handler.set(value), failure);
    client[method] = async () => { throw new Error("offline"); };
    await assert.rejects(handler.set(value), failure);
  });
}
