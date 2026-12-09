import { afterEach, expect, it, vi } from "vitest";
import {
  initTelemetry,
  reportEvent,
  reportGameError,
  reportGraphicsError,
  reportMeasurement,
} from "../../src/client/Telemetry";

const initializeFaro = vi.hoisted(() => vi.fn());
vi.mock("@grafana/faro-web-sdk", () => ({ initializeFaro }));

afterEach(() => vi.unstubAllGlobals());

it("keeps every diagnostic local without loading a telemetry SDK", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const warn = console.warn;
  const error = console.error;
  expect(await initTelemetry()).toBeNull();
  reportGameError("failure", "details", "game", "player", "simulation");
  reportGraphicsError("context lost", { game: "game" });
  reportMeasurement("frame", { milliseconds: 16 }, { game: "game" });
  reportEvent("finished", { game: "game" });
  await Promise.resolve();
  expect(initializeFaro).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(console.warn).toBe(warn);
  expect(console.error).toBe(error);
});
