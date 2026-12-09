import type { Faro } from "@grafana/faro-web-sdk";

// The local fork retains diagnostics in the browser and sends no telemetry.
export function initTelemetry(): Promise<Faro | null> {
  return Promise.resolve(null);
}

export function resetTelemetry(): void {}
export function reportGameError(
  _error: string,
  _message: string | undefined,
  _gameID: string,
  _clientID: string | undefined,
  _type: string,
): void {}
export function reportGraphicsError(
  _message: string,
  _context: Record<string, string>,
): void {}
export function reportMeasurement(
  _type: string,
  _values: Record<string, number>,
  _context: Record<string, string>,
): void {}
export function reportEvent(
  _name: string,
  _attributes: Record<string, string>,
): void {}
