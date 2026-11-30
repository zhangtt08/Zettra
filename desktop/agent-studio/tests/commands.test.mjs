import test from "node:test";
import assert from "node:assert/strict";
import { commandIntent, planOption } from "../ui/commands-ui.js";

test("goal control follows declared actions rather than an Agent name", () => {
  assert.equal(commandIntent("/goal pause", { goalActions: [] }).type, "unsupported");
  assert.deepEqual(commandIntent("/goal pause", { goalActions: ["pause"] }), { type: "goal", action: "pause" });
  assert.deepEqual(commandIntent("/goal finish the work", { goalActions: ["set"] }), { type: "goal", action: "set", objective: "finish the work" });
  assert.equal(commandIntent("/goal finish the work", { commands: [{ name: "goal" }] }).type, "native");
});
test("plan mode selects only the advertised independent control", () => {
  const modern = { options: [{ id: "plan_mode", type: "boolean", currentValue: false }] };
  assert.deepEqual(planOption(modern), { id: "plan_mode", on: true, off: false, current: false });
  assert.equal(commandIntent("/plan review this", modern).argument, "review this");
  const legacy = { options: [{ id: "collaboration_mode", type: "select", options: [{ value: "default" }, { value: "plan" }], currentValue: "default" }] };
  assert.equal(planOption(legacy).on, "plan");
  assert.equal(commandIntent("/plan", { options: [] }).type, "unsupported");
});
test("ordinary absolute paths stay text and native commands require discovery", () => {
  assert.equal(commandIntent("/home/user/project", {}).type, "ordinary");
  assert.equal(commandIntent("/review diff", { commands: [{ name: "/review" }] }).type, "native");
  assert.equal(commandIntent("/unknown", { commands: [] }).type, "unsupported");
  assert.equal(commandIntent("/new", {}).type, "new");
});
