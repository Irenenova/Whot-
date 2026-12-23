import assert from "node:assert/strict";
import test from "node:test";
import { resolveTheme } from "../../src/ui/theme.js";

test("saved theme preference takes precedence over the device setting", () => {
  assert.equal(resolveTheme("dark", false), "dark");
  assert.equal(resolveTheme("light", true), "light");
});

test("the device preference is used when there is no saved theme", () => {
  assert.equal(resolveTheme(null, true), "dark");
  assert.equal(resolveTheme(null, false), "light");
});

test("invalid saved theme values fall back to the device preference", () => {
  assert.equal(resolveTheme("sepia", true), "dark");
  assert.equal(resolveTheme("sepia", false), "light");
});
