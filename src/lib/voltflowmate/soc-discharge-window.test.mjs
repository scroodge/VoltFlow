import test from "node:test";
import assert from "node:assert/strict";
import { measureSocDischargeWindow } from "./soc-discharge-window.ts";

const drive = (distance_km, soc_start, soc_end) => ({
  distance_km, soc_start, soc_end, ended_at: "2026-12-16T08:00:00Z",
});
const newer = drive(25, 75, 73);
const older = drive(25, 82, 80);

for (const missing of [drive(4, null, 76), drive(4, 79, null), drive(4, 79, -1), drive(4, 79, 79)]) {
  test(`excluded intervening drive cannot be counted as parked drain: ${JSON.stringify(missing)}`, () => {
    const result = measureSocDischargeWindow([newer, missing, older], 73);
    assert.equal(result.parkedSocDelta, 0);
    assert.equal(result.drivingSocDelta, 4);
    assert.equal(result.distanceKm, 50);
  });
}

test("complete intervening drive preserves measured parking gaps", () => {
  const result = measureSocDischargeWindow([newer, drive(4, 79, 76), older], 73);
  assert.equal(result.parkedSocDelta, 2);
  assert.equal(result.drivingSocDelta, 7);
});
