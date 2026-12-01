import test from "node:test";
import assert from "node:assert/strict";
import { menuForRole, canAccess } from "../src/lib/rbac.ts";

test("menuForRole hides availability (Siteplan) and bus_layout (Denah Kursi Bus) when enabledMenus is undefined", () => {
  const keys = menuForRole("manager", undefined).map((m) => m.key);
  assert.equal(keys.includes("availability"), false);
  assert.equal(keys.includes("bus_layout"), false);
  assert.equal(keys.includes("chatbot"), true);
  assert.equal(keys.includes("products"), true);
  assert.equal(canAccess("manager", "availability", undefined), false);
  assert.equal(canAccess("manager", "bus_layout", undefined), false);
});

test("menuForRole hides availability and bus_layout when enabledMenus is empty array", () => {
  const keys = menuForRole("manager", []).map((m) => m.key);
  assert.equal(keys.includes("availability"), false);
  assert.equal(keys.includes("bus_layout"), false);
});

test("menuForRole shows availability or bus_layout ONLY when explicitly enabled in enabledMenus", () => {
  const propKeys = menuForRole("manager", ["overview", "chatbot", "availability"]).map((m) => m.key);
  assert.equal(propKeys.includes("availability"), true);
  assert.equal(propKeys.includes("bus_layout"), false);

  const busKeys = menuForRole("manager", ["overview", "chatbot", "bus_layout"]).map((m) => m.key);
  assert.equal(busKeys.includes("bus_layout"), true);
  assert.equal(busKeys.includes("availability"), false);
});
