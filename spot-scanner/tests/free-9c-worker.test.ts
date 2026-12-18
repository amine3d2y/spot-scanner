import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  order: [] as string[],
  runScan4h: vi.fn(), runFreeScan4h: vi.fn(), hasScan: vi.fn(), hasFree: vi.fn(), stale: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/scan/scan4h", () => ({ runScan4h: m.runScan4h }));
vi.mock("@/lib/free/scan", () => ({ runFreeScan4h: m.runFreeScan4h, hasFreeScanForBoundary: m.hasFree }));
vi.mock("@/lib/scan/runs", () => ({ hasScanForBoundary: m.hasScan, markStaleRuns: m.stale }));

import { runScan4hIfMissed, runScan4hJob } from "@/worker/jobs/scan-4h";

beforeEach(() => {
  vi.clearAllMocks(); m.order.length = 0;
  vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {});
  m.runScan4h.mockImplementation(async () => { m.order.push("code"); return { scanned: 1, candidates: 0, summary: {} }; });
  m.runFreeScan4h.mockImplementation(async () => { m.order.push("free"); return { skipped: "disabled" }; });
  m.stale.mockResolvedValue(0); m.hasScan.mockResolvedValue(true); m.hasFree.mockResolvedValue(true);
});

describe("scan-4h job order", () => {
  it("runs the CODE_REVIEW scan first and the FREE scan after it", async () => {
    await runScan4hJob();
    expect(m.order).toEqual(["code", "free"]);
  });
  it("a failing CODE_REVIEW scan does not block FREE, and its error is still raised", async () => {
    m.runScan4h.mockImplementation(async () => { m.order.push("code"); throw new Error("code boom"); });
    await expect(runScan4hJob()).rejects.toThrow("code boom");
    expect(m.order).toEqual(["code", "free"]);
  });
  it("a failing FREE scan never fails the job", async () => {
    m.runFreeScan4h.mockRejectedValue(new Error("free boom"));
    await expect(runScan4hJob()).resolves.toBeUndefined();
  });
  it("releases the lock so the next close can run", async () => {
    await runScan4hJob(); await runScan4hJob();
    expect(m.runScan4h).toHaveBeenCalledTimes(2);
  });
});

describe("runScan4hIfMissed", () => {
  it("CODE_REVIEW missed: runs the whole job (code, then free)", async () => {
    m.hasScan.mockResolvedValue(false);
    await runScan4hIfMissed();
    expect(m.order).toEqual(["code", "free"]);
  });
  it("only FREE missed: catches up on FREE alone", async () => {
    m.hasFree.mockResolvedValue(false);
    await runScan4hIfMissed();
    expect(m.order).toEqual(["free"]);
  });
  it("both already done: does nothing", async () => {
    await runScan4hIfMissed();
    expect(m.order).toEqual([]);
  });
});
