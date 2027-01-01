import test from "node:test";
import assert from "node:assert/strict";
import { stepRouteMapZoom } from "./route-map-viewport.ts";

test("zoom and pan update together through rapid queued zoom changes", () => {
  const initial = { zoomOffset: 0, pan: { x: 12, y: -4 } };
  const zoomed = stepRouteMapZoom(15, initial.zoomOffset, initial.pan, 1);
  const next = stepRouteMapZoom(15, zoomed.zoomOffset, zoomed.pan, 1);
  assert.deepEqual(next, { zoomOffset: 2, pan: { x: 48, y: -16 } });
  assert.deepEqual(stepRouteMapZoom(15, next.zoomOffset, next.pan, -2), initial);
  assert.deepEqual(initial.pan, { x: 12, y: -4 });
});

test("zoom clamp does not scale pan when minimum or maximum is reached", () => {
  const pan = { x: 5, y: -2 };
  assert.deepEqual(stepRouteMapZoom(19, 0, pan, 1), { zoomOffset: 0, pan });
  assert.deepEqual(stepRouteMapZoom(2, 0, pan, -1), { zoomOffset: 0, pan });
  assert.deepEqual(stepRouteMapZoom(18, 0, pan, 3), { zoomOffset: 1, pan: { x: 10, y: -4 } });
});
