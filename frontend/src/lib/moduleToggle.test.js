import test from "node:test";
import assert from "node:assert/strict";

import { alsoTurnsOff, alsoTurnsOn } from "./moduleToggle.js";

const m = (id, enabled, requires = [], required_by = []) => ({ id, enabled, requires, required_by });

test("apagar arrastra a lo que depende; encender, a lo que necesita", () => {
  const list = [m("serve", true, [], ["mcp"]), m("mcp", true, ["serve"])];
  assert.deepEqual(alsoTurnsOff(list, "serve"), ["mcp"]);
  assert.deepEqual(alsoTurnsOff(list, "mcp"), []);
  const off = [m("serve", false, [], ["mcp"]), m("mcp", false, ["serve"])];
  assert.deepEqual(alsoTurnsOn(off, "mcp"), ["serve"]);
  assert.deepEqual(alsoTurnsOff(off, "serve"), []);
});
