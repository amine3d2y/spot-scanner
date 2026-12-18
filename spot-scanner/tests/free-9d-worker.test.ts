import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  order: [] as string[],
  runScan4h: vi.fn(), runFreeScan4h: vi.fn(), hasScan: vi.fn(), hasFree: vi.fn(), stale: vi.fn(), flush: vi.fn(), getSettings: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/scan/scan4h", () => ({ runScan4h: m.runScan4h }));
vi.mock("@/lib/free/scan", () => ({ runFreeScan4h: m.runFreeScan4h, hasFreeScanForBoundary: m.hasFree }));
vi.mock("@/lib/scan/runs", () => ({ hasScanForBoundary: m.hasScan, markStaleRuns: m.stale }));
vi.mock("@/lib/alerts/notify", () => ({ flushNewSignalAlerts: m.flush }));
vi.mock("@/lib/settings", () => ({ getSettings: m.getSettings }));

import { runScan4hJob } from "@/worker/jobs/scan-4h";

const alert = { id: 7, symbol: "BTCUSDT" };

beforeEach(() => {
  vi.clearAllMocks(); m.order.length = 0;
  vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {});
  m.getSettings.mockResolvedValue({ freeModeEnabled: true });
  m.runScan4h.mockImplementation(async (o: { deferAlerts?: unknown[] }) => { m.order.push("code"); o.deferAlerts?.push(alert); return { scanned: 1, candidates: 1, summary: {} }; });
  m.runFreeScan4h.mockImplementation(async () => { m.order.push("free"); return { skipped: "disabled" }; });
  m.flush.mockImplementation(async () => { m.order.push("flush"); });
});

describe("CODE_REVIEW alerts wait for the FREE scan (so agreeing signals give one alert)", () => {
  it("FREE on: code scan defers its alerts, FREE runs, then they are sent", async () => {
    await runScan4hJob();
    expect(m.order).toEqual(["code", "free", "flush"]);
    expect(m.flush).toHaveBeenCalledWith([alert]);
  });
  it("FREE off: nothing is deferred and the code scan behaves as before", async () => {
    m.getSettings.mockResolvedValue({ freeModeEnabled: false });
    await runScan4hJob();
    expect(m.runScan4h).toHaveBeenCalledWith({});
    expect(m.flush).toHaveBeenCalledWith([]);
  });
  it("unreadable settings count as FREE off", async () => {
    m.getSettings.mockRejectedValue(new Error("db down"));
    await runScan4hJob();
    expect(m.runScan4h).toHaveBeenCalledWith({});
  });
  it("alerts are still sent when the code scan fails, and its error is raised", async () => {
    m.runScan4h.mockImplementation(async (o: { deferAlerts?: unknown[] }) => { m.order.push("code"); o.deferAlerts?.push(alert); throw new Error("code boom"); });
    await expect(runScan4hJob()).rejects.toThrow("code boom");
    expect(m.order).toEqual(["code", "free", "flush"]);
    expect(m.flush).toHaveBeenCalledWith([alert]);
  });
  it("alerts are still sent when the FREE scan fails", async () => {
    m.runFreeScan4h.mockRejectedValue(new Error("free boom"));
    await expect(runScan4hJob()).resolves.toBeUndefined();
    expect(m.flush).toHaveBeenCalledWith([alert]);
  });
  it("a failing flush never fails the job", async () => {
    m.flush.mockRejectedValue(new Error("telegram boom"));
    await expect(runScan4hJob()).resolves.toBeUndefined();
  });
});
