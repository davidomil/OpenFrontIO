import { afterEach, describe, expect, it } from "vitest";
import { getApiBase } from "../../src/client/ApiBase";
import { ClientEnv } from "../../src/client/ClientEnv";

afterEach(() => localStorage.clear());

describe("local API routing", () => {
  it("uses the page origin for accounts, keys, and matchmaking", () => {
    expect(getApiBase()).toBe(`${window.location.origin}/local-api`);
    expect(ClientEnv.jwtIssuer()).toBe(getApiBase());
  });
  it("ignores a stored upstream API override", () => {
    localStorage.setItem("apiHost", "https://api.openfront.io");
    expect(getApiBase()).toBe(`${window.location.origin}/local-api`);
    expect(ClientEnv.jwtIssuer()).toBe(getApiBase());
  });
});
