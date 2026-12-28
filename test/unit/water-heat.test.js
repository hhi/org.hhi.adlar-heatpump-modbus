/**
 * Heat output (v3.19.0): one calculation for the sensor, live monitoring and the widget.
 */

'use strict';

/* eslint-disable mocha/handle-done-callback -- node:test passes a context, not a completion callback. */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  HeatMeter, heatToWaterW, thermalPowerKw, thermalPowerSensorValue,
} = require('../../.homeybuild/lib/shared/water-heat');
const aurora2 = require('../../.homeybuild/lib/modbus/services/widget-state-service');

test('heat output: heating, cooling, standstill and missing measurements', () => {
  assert.ok(Math.abs(thermalPowerKw(17, 4.5, true, undefined) - 5.34) < 0.01);
  assert.equal(thermalPowerKw(17, -4.5, true, undefined), thermalPowerKw(17, 4.5, true, undefined));
  assert.equal(thermalPowerKw(17, 4.5, false, undefined), 0);
  assert.equal(thermalPowerKw(null, 4.5, true, undefined), null);
  assert.equal(thermalPowerKw(17, null, true, undefined), null);
  assert.equal(thermalPowerKw(20, 50, true, undefined), null); // 69.8 kW: a misread sensor
  assert.equal(thermalPowerKw(20, -50, true, undefined), null);
  assert.equal(thermalPowerKw(20, 50, false, undefined), 0);

  const data = { waterFlowRate: 17, inletTemperature: 31.5, outletTemperature: 36 };
  assert.equal(thermalPowerSensorValue(data, true), 5.3);
  assert.equal(thermalPowerSensorValue(data, false), 0);
  assert.equal(thermalPowerSensorValue({}, false), 0);
  for (const missing of Object.keys(data)) {
    assert.equal(thermalPowerSensorValue({ ...data, [missing]: undefined }, true), null, missing);
  }
  assert.equal(thermalPowerSensorValue({ ...data, inletTemperature: NaN }, true), null);
});

test('delivered heat: heating, defrosting, cooling, standstill and impossible values', () => {
  const heating = {
    waterFlowRate: 10, inletTemperature: 30, outletTemperature: 35, systemMode: 'Heating',
  };
  const cold = { ...heating, outletTemperature: 28 };
  assert.equal(Math.round(heatToWaterW(heating, true)), 3490);
  assert.equal(Math.round(heatToWaterW({ ...cold, isDefrosting: true }, true)), -1396);
  assert.equal(Math.round(heatToWaterW({ ...cold, isDefrosting: true, systemMode: 'cold' }, true)), -1396);
  assert.equal(Math.round(heatToWaterW(cold, true)), -1396, 'cold water just after a start');
  for (const systemMode of ['Cooling', 'Hot Water + Cooling', 'cold', 'Cool', 'Auto', undefined]) {
    assert.equal(heatToWaterW({ ...cold, systemMode }, true), null, `cooling in ${systemMode}`);
    assert.equal(Math.round(heatToWaterW({ ...heating, systemMode }, true)), 3490, `hot water in ${systemMode}`);
  }
  assert.equal(heatToWaterW(heating, false), null);
  assert.equal(heatToWaterW({ ...heating, outletTemperature: 300 }, true), null);
  for (const missing of ['waterFlowRate', 'inletTemperature', 'outletTemperature']) {
    assert.equal(heatToWaterW({ ...heating, [missing]: undefined }, true), null, missing);
    assert.equal(heatToWaterW({ ...heating, [missing]: NaN }, true), null, missing);
  }
});

test('the heat meter counts a value until the next one, and at most one minute over a gap', (context) => {
  let now = Date.UTC(2026, 11, 20);
  context.mock.method(Date, 'now', () => now);
  let total = 0;
  const meter = new HeatMeter((wh) => {
    total += wh;
  });
  const totalAfter = (seconds, heatW, maxGapMs) => {
    now += seconds * 1000;
    meter.measure(heatW, maxGapMs);
    return Math.round(total * 1000) / 1000;
  };
  assert.equal(totalAfter(0, 3600), 0);
  assert.equal(totalAfter(30, 7200), 30);
  assert.equal(totalAfter(30, -3600), 90);
  assert.equal(totalAfter(30, null), 60);
  assert.equal(totalAfter(600, 3600), 60, 'nothing counts after null');
  assert.equal(totalAfter(600, 3600), 120, 'one minute of a gap');
  assert.equal(totalAfter(240, 3600, 240000), 360, 'a longer reading interval');
  assert.equal(totalAfter(-60, null), 360, 'the clock was set back');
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

/** Outlet colder than inlet while the compressor runs, as just after a start: no heat, unless the heat pump may be cooling. */
const COLD_OUTLET = { waterFlowRate: 20, inletTemperature: 30, outletTemperature: 29 };

test('heat output: cold water from the heat pump is not heat, except in a mode that can cool', () => {
  for (const systemMode of ['Heating', 'Hot Water', 'Hot Water + Floor Heating', 'Heat', 'Off', 'heating', 'hot_water']) {
    assert.equal(thermalPowerSensorValue({ ...COLD_OUTLET, systemMode }, true), 0, systemMode);
    assert.equal(thermalPowerSensorValue({ ...COLD_OUTLET, outletTemperature: 31, systemMode }, true), 1.4, systemMode);
  }
  for (const systemMode of ['Cooling', 'Hot Water + Cooling', 'Cool', 'Auto', 'cold', 'cold_and_hotwater', undefined]) {
    assert.equal(thermalPowerSensorValue({ ...COLD_OUTLET, systemMode }, true), 1.4, String(systemMode));
  }
  assert.equal(thermalPowerSensorValue({ ...COLD_OUTLET, outletTemperature: -50, systemMode: 'Heating' }, true), null);
});

for (const [name, { buildLiveOperationWidgetState }, heating, cooling] of [
  ['Aurora I/II', aurora2, 'Heating', 'Cooling'],
]) {
  test(`${name}: live monitoring and the widget show no heat output for cold water, except while cooling`, () => {
    const outputIn = (mode) => {
      const caps = {
        'measure_temperature.outlet': 29,
        'measure_temperature.inlet': 30,
        measure_water: 20,
        measure_power: 700,
        adlar_state_compressor_state: true,
        adlar_compressor_on: true,
      };
      const { process } = buildLiveOperationWidgetState({
        device: { hasCapability: (id) => id in caps, getCapabilityValue: (id) => caps[id], getName: () => 'Heat pump' },
        snapshot: {
          ts: Date.now(), control: { modeName: mode }, sensors: {}, power: {}, cop: {}, status: { activeFaults: [] },
        },
      });
      return [process.thermalPowerKw, process.liveCopEstimate];
    };
    assert.deepEqual(outputIn(heating), [0, 0]);
    assert.deepEqual(outputIn(cooling), [1.4, 2]);
  });
}
