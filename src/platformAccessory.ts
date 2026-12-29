import type { CharacteristicValue, PlatformAccessory } from "homebridge";

import type { NZBGetPlatform } from "./platform.js";
import { Client } from "@jc21/nzbget-jsonrpc-api";
import { NZBConfig } from "./settings.js";

export class NZBGetPlatformAccessory {
  private readonly ng: Client;
  private readonly config: NZBConfig & {
    rateMultiplier: number;
  };

  private statusRequest?: ReturnType<Client["status"]>;

  private getStatus() {
    if (this.statusRequest) return this.statusRequest;

    // HomeKit dispatches a batch of characteristic reads synchronously. A slow
    // or stalled request must not hold up the next batch.
    const request = this.ng.status();
    this.statusRequest = request;
    queueMicrotask(() => {
      if (this.statusRequest === request) this.statusRequest = undefined;
    });
    return request;
  }

  private async setCommand(send: () => Promise<boolean>): Promise<void> {
    this.statusRequest = undefined;
    try {
      if (await send()) return;
    } catch {
      // Transport errors can contain the authenticated RPC URL.
    }
    const { HapStatusError, HAPStatus } = this.platform.api.hap;
    throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  }

  constructor(
    private readonly platform: NZBGetPlatform,
    private readonly accessory: PlatformAccessory,
    _config: NZBConfig
  ) {
    this.config = {
      rateMultiplier: 1_000,
      ..._config,
    };

    const url = new URL(
      `${this.config.protocol}://${this.config.host}:${this.config.port}/${this.config.username}:${this.config.password}/jsonrpc`
    );

    this.ng = new Client(url);

    // this.ng.status().then((s) => {
    //   console.log(s);
    // });

    // set accessory information
    this.accessory
      .getService(this.platform.Service.AccessoryInformation)!
      .setCharacteristic(this.platform.Characteristic.Manufacturer, "NZBGet")
      .setCharacteristic(this.platform.Characteristic.Model, "NZBGet")
      .setCharacteristic(this.platform.Characteristic.SerialNumber, "NZBGet");

    // Download

    const Download =
      this.accessory.getService("Download") ||
      this.accessory.addService(
        this.platform.Service.Switch,
        "Download",
        "download"
      );
    Download.setCharacteristic(this.platform.Characteristic.Name, "Download");
    Download.setCharacteristic(
      this.platform.Characteristic.ConfiguredName,
      "Download"
    );
    Download.getCharacteristic(this.platform.Characteristic.On)
      .onSet((value: CharacteristicValue) => {
        this.platform.log.debug("Setting Download to", value);
        return this.setCommand(() =>
          value ? this.ng.resumedownload() : this.ng.pausedownload()
        );
      })
      .onGet(() => this.getStatus().then((status) => !status.DownloadPaused));

    // Post Processing

    const PostProcessing =
      this.accessory.getService("Post Processing") ||
      this.accessory.addService(
        this.platform.Service.Switch,
        "Post Processing",
        "post_processing"
      );

    PostProcessing.setCharacteristic(
      this.platform.Characteristic.Name,
      "Post Processing"
    );
    PostProcessing.setCharacteristic(
      this.platform.Characteristic.ConfiguredName,
      "Post Processing"
    );

    PostProcessing.getCharacteristic(this.platform.Characteristic.On)
      .onSet((value: CharacteristicValue) => {
        this.platform.log.debug("Setting Post Processing to", value);
        return this.setCommand(() =>
          value ? this.ng.resumepost() : this.ng.pausepost()
        );
      })
      .onGet(() => this.getStatus().then((status) => !status.PostPaused));

    // Download Rate
    const SpeedLimit =
      this.accessory.getService("Speed Limit") ||
      this.accessory.addService(
        this.platform.Service.Fan,
        "Speed Limit",
        "speed_limit"
      );
    SpeedLimit.setCharacteristic(
      this.platform.Characteristic.Name,
      "Speed Limit"
    );
    SpeedLimit.setCharacteristic(
      this.platform.Characteristic.ConfiguredName,
      "Speed Limit"
    );
    SpeedLimit.getCharacteristic(this.platform.Characteristic.On)
      .onSet((value: CharacteristicValue) => {
        this.platform.log.debug("Setting Speed Limit (on/off) to", value);
        return this.setCommand(() => this.ng.rate(value ? 100 : 0));
      })
      .onGet(() =>
        this.getStatus().then((status) => status.DownloadLimit !== 0)
      );
    SpeedLimit.getCharacteristic(this.platform.Characteristic.RotationSpeed)
      .onSet((value: CharacteristicValue) => {
        this.platform.log.debug("Setting Speed Limit to", value);
        if (typeof value !== "number") throw new Error();
        return this.setCommand(() =>
          this.ng.rate(Math.floor(value * this.config.rateMultiplier))
        );
      })
      .onGet(() =>
        this.getStatus().then((status) => {
          return Math.floor(
            status.DownloadLimit / (1024 * this.config.rateMultiplier)
          );
        })
      );

    // Scan
    const Scan =
      this.accessory.getService("Scan") ||
      this.accessory.addService(this.platform.Service.Switch, "Scan", "scan");
    Scan.setCharacteristic(this.platform.Characteristic.Name, "Scan");
    Scan.setCharacteristic(this.platform.Characteristic.ConfiguredName, "Scan");
    Scan.getCharacteristic(this.platform.Characteristic.On)
      .onSet((value: CharacteristicValue) => {
        this.platform.log.debug("Setting Scan to", value);
        return this.setCommand(() =>
          value ? this.ng.resumescan() : this.ng.pausescan()
        );
      })
      .onGet(() => this.getStatus().then((status) => !status.ScanPaused));
  }
}
