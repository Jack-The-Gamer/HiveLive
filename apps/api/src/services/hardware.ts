import type { FastifyBaseLogger } from "fastify";
import { detectHwAccel, encoderLabel, HW_LABELS, type HwAccel, type HwSetting } from "@hivelive/media";
import type { HardwareStatusView } from "@hivelive/shared";

/** A hardware encoder that fails this many conversions in a row is set aside until the server restarts. */
const MAX_FAILURES = 3;

/**
 * Which encoder video conversions use (blueprint §8.3): the GPU found at startup (HW_ACCEL=auto, or a named
 * method), or libx264. Conversions report back, so a GPU that keeps failing is dropped for software.
 */
export class Hardware {
  private failures = 0;
  private gaveUp: string | null = null;

  constructor(private readonly deps: { setting: HwSetting; device: string; log: FastifyBaseLogger }) {}

  /** Starts detection in the background (the test encode takes a second or two), and logs the result. */
  warmUp(): void {
    void this.detection().then(({ hw, tried }) => {
      const notes = tried.map((t) => `${HW_LABELS[t.method]}: ${t.error}`).join("; ");
      this.deps.log.info(`Video conversion: ${encoderLabel(hw)}${notes ? ` (skipped ${notes})` : ""}`);
    });
  }

  private detection() {
    return detectHwAccel(this.deps.setting, { device: this.deps.device });
  }

  /** The encoder to use now: null means software. */
  async current(): Promise<HwAccel | null> {
    if (this.gaveUp) return null;
    return (await this.detection()).hw;
  }

  /** A conversion with this encoder failed before producing anything. */
  failed(hw: HwAccel, reason: string): void {
    this.failures++;
    this.deps.log.warn(`${HW_LABELS[hw.method]} conversion failed, using software instead: ${reason}`);
    if (this.failures >= MAX_FAILURES && !this.gaveUp) {
      this.gaveUp = `${HW_LABELS[hw.method]} failed ${MAX_FAILURES} conversions in a row: ${reason}`;
      this.deps.log.warn(`Not using ${HW_LABELS[hw.method]} again until HiveLive restarts`);
    }
  }

  /** A conversion with this encoder worked. */
  succeeded(): void {
    this.failures = 0;
  }

  async status(): Promise<HardwareStatusView> {
    const { hw, tried } = await this.detection();
    const active = this.gaveUp ? null : hw;
    return {
      setting: this.deps.setting,
      encoder: encoderLabel(active),
      hardware: active !== null,
      problem: this.gaveUp,
      tried: tried.map((t) => ({ method: HW_LABELS[t.method], error: t.error })),
    };
  }
}
