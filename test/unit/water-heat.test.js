/**
 * Heat output (v3.19.0): one calculation for the sensor, live monitoring and the widget.
 */

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { thermalPowerKw, thermalPowerSensorValue } = require('../../.homeybuild/lib/shared/water-heat');
const aurora2 = require('../../.homeybuild/lib/modbus/services/widget-state-service');

test('heat output: heating, cooling, standstill and missing measurements', () => {
  assert.ok(Math.abs(thermalPowerKw(17, 4.5, true) - 5.34) < 0.01);
  assert.equal(thermalPowerKw(17, -4.5, true), thermalPowerKw(17, 4.5, true));
  assert.equal(thermalPowerKw(17, 4.5, false), 0);
  assert.equal(thermalPowerKw(null, 4.5, true), null);
  assert.equal(thermalPowerKw(17, null, true), null);
  assert.equal(thermalPowerKw(20, 50, true), null); // 69.8 kW: a misread sensor
  assert.equal(thermalPowerKw(20, -50, true), null);
  assert.equal(thermalPowerKw(20, 50, false), 0);

  const data = { waterFlowRate: 17, inletTemperature: 31.5, outletTemperature: 36 };
  assert.equal(thermalPowerSensorValue(data, true), 5.3);
  assert.equal(thermalPowerSensorValue(data, false), 0);
  assert.equal(thermalPowerSensorValue({}, false), 0);
  for (const missing of Object.keys(data)) {
    assert.equal(thermalPowerSensorValue({ ...data, [missing]: undefined }, true), null, missing);
  }
  assert.equal(thermalPowerSensorValue({ ...data, inletTemperature: NaN }, true), null);
});

for (const [name, { buildLiveOperationWidgetState }] of [['Aurora I/II', aurora2]]) {
  test(`${name}: live monitoring shows no heat output while defrosting or standing still`, () => {
    const caps = {
      'measure_temperature.outlet': 36,
      'measure_temperature.inlet': 31.5,
      measure_water: 17,
      measure_power: 1500,
      adlar_defrosting: false,
      adlar_state_defrost_state: false,
      adlar_state_compressor_state: true,
      adlar_compressor_on: true,
    };
    const build = (changes) => buildLiveOperationWidgetState({
      device: {
        hasCapability: (id) => id in caps,
        getCapabilityValue: (id) => ({ ...caps, ...changes })[id],
        getName: () => 'Heat pump',
      },
      snapshot: null,
    }).process;
    const running = build({});
    assert.deepEqual([running.thermalPowerKw, running.liveCopEstimate], [5.34, 3.6]);
    for (const changes of [
      { adlar_defrosting: true, adlar_state_defrost_state: true },
      { adlar_state_compressor_state: false, adlar_compressor_on: false },
    ]) {
      const idle = build(changes);
      assert.deepEqual([idle.thermalPowerKw, idle.liveCopEstimate], [0, null]);
    }
    const misread = build({ 'measure_temperature.outlet': 300 });
    assert.deepEqual([misread.thermalPowerKw, misread.liveCopEstimate], [null, null]);
  });
}
