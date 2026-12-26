import assert from "node:assert/strict";
import test from "node:test";
import { NZBGetPlatform } from "../dist/platform.js";

function discover(instances, extra = []) {
  const generated = [];
  const restored = [];
  const registered = [];
  const unregistered = [];

  class Accessory {
    constructor(name, uuid) {
      this.displayName = name;
      this.UUID = uuid;
    }
    getService() { return this; }
    setCharacteristic() { return this; }
    getCharacteristic() { return this; }
    onSet() { return this; }
    onGet() {
      restored.push(this.UUID);
      return this;
    }
  }

  const api = {
    on() {},
    hap: {
      Service: {}, Characteristic: {},
      uuid: { generate(id) { generated.push(id); return "uuid-" + id; } },
    },
    platformAccessory: Accessory,
    registerPlatformAccessories(_, __, list) { registered.push(...list); },
    unregisterPlatformAccessories(_, __, list) { unregistered.push(...list); },
  };
  const platform = new NZBGetPlatform({ debug() {}, info() {} }, { instances }, api);
  platform.configureAccessory(new Accessory("Keep", "uuid-keep"));
  platform.configureAccessory(new Accessory("Stale", "uuid-stale"));
  for (const entry of extra) platform.configureAccessory(entry);
  platform.discoverDevices();
  return {
    generated,
    initialized: [...new Set(restored)],
    registered: registered.map(a => a.UUID),
    unregistered: unregistered.map(a => a.UUID),
  };
}

test("discovery generates each UUID once and unregisters only stale accessories", () => {
  const instances = ["keep", "new"].map(id => ({
    id, name: id, protocol: "http", host: "localhost", port: 6789,
  }));

  assert.deepEqual(discover(instances), {
    generated: ["keep", "new"],
    initialized: ["uuid-keep", "uuid-new"],
    registered: ["uuid-new"],
    unregistered: ["uuid-stale"],
  });
});

test("absent or empty instances unregister every restored accessory", () => {
  for (const instances of [undefined, []]) {
    assert.deepEqual(discover(instances), {
      generated: [], initialized: [], registered: [],
      unregistered: ["uuid-keep", "uuid-stale"],
    });
  }
});

test("cached UUID lookups stay linear and the first match wins", () => {
  const instances = Array.from({ length: 64 }, (_, i) => ({
    id: String(i), name: String(i), protocol: "http", host: "localhost", port: 6789,
  }));
  let reads = 0;
  const cached = instances.map(({ id }) => ({
    displayName: "Stale " + id,
    get UUID() { reads++; return "stale-" + id; },
  }));
  const duplicate = { displayName: "Second", UUID: "uuid-keep" };
  const result = discover([...instances, { ...instances[0], id: "keep" }], [...cached, duplicate]);

  assert.deepEqual(result.unregistered, ["uuid-stale", ...instances.map(({ id }) => "stale-" + id)]);
  assert.deepEqual(result.registered, instances.map(({ id }) => "uuid-" + id));
  assert.equal(result.initialized.at(-1), "uuid-keep");
  assert.ok(reads <= 4 * cached.length, "each restored UUID needs only a bounded number of reads");
});
