import { ClientEnv } from "./ClientEnv";

export function getApiBase() {
  return `${window.location.origin}/local-api`;
}

export function getAudience() {
  // Sourced from BOOTSTRAP_CONFIG (server/desktop-injected) rather than
  // window.location, so the desktop app (app://openfront) targets real infra.
  return ClientEnv.jwtAudience();
}
