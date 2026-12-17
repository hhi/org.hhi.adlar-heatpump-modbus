'use strict';

/* eslint-disable mocha/handle-done-callback -- node:test passes a context. */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ModbusCOPService } = require('../../.homeybuild/lib/modbus/services/modbus-cop-service');

const measurement = {
  control: { modeName: 'Heating' },
  power: { inputPowerKw: 1.24, derivedPowerKw: 1.24 },
  status: { defrosting: false },
  sensors: {
    inletT6: { value: 30 },
    outletT7: { value: 34 },
    retourTE1: { value: 30 },
    aanvoerTA: { value: 34 },
    waterFlow: { value: 18, unit: 'L/min' },
    compRunningFreq: { value: 45 },
  },
};

function makeDevice(store = {}) {
  const values = {};
  const device = {
    hasCapability: () => false,
    getSetting: () => undefined,
    getCapabilityValue: () => null,
    getStoreValue: (key) => store[key],
    setStoreValue: async (key, value) => {
      store[key] = structuredClone(value);
    },
    homey: { __: (key) => key, log: () => {} },
    log: () => {},
  };
  return {
    device,
    store,
    values,
    set: (capability, value) => {
      values[capability] = value;
    },
  };
}

test('Modbus restores the last accepted COP and both series without onUninit', async (context) => {
  let now = Date.UTC(2026, 11, 17, 9);
  context.mock.method(Date, 'now', () => now);
  const {
    device, store, values, set,
  } = makeDevice();
  const running = new ModbusCOPService({ device });
  await running.processSnapshot(measurement, set);
  const first = store.latest_cop_measurement.point;
  assert.equal(first.timestamp, now);
  assert.equal(values.adlar_cop, Number(first.cop.toFixed(2)));
  assert.equal(store.rolling_cop_data.dataPoints.length, 1);
  assert.equal(store.scop_data.dailyData[0][1].measurements.length, 1);

  now += 10_000;
  await running.processSnapshot({ ...measurement, power: { inputPowerKw: 1.3, derivedPowerKw: 1.3 } }, set);
  const latest = store.latest_cop_measurement;
  assert.equal(latest.point.timestamp, now);
  assert.notEqual(latest.point.cop, first.cop);
  assert.equal(values.adlar_cop, Number(latest.point.cop.toFixed(2)));
  assert.deepEqual(store.rolling_cop_data.dataPoints, [first]);

  const restarted = new ModbusCOPService({ device });
  await restarted.restore();
  assert.deepEqual(restarted.getCOPDiagnostic(), latest.diagnostic);
  assert.deepEqual(restarted.getRollingCOPCalculator().exportData(), store.rolling_cop_data);
});

test('Modbus waits for storage and retries a failed last-COP write on a later poll', async () => {
  const {
    device, store, values, set,
  } = makeDevice();
  const { setStoreValue } = device;
  let announceWrite;
  let finishWrite;
  const started = new Promise((resolve) => {
    announceWrite = resolve;
  });
  const held = new Promise((resolve) => {
    finishWrite = resolve;
  });
  device.setStoreValue = async (key, value) => {
    if (key === 'latest_cop_measurement') {
      announceWrite();
      await held;
      throw new Error('Temporary store failure');
    }
    await setStoreValue(key, value);
  };
  const running = new ModbusCOPService({ device });
  const inFlight = running.processSnapshot(measurement, set);
  try {
    await Promise.race([started, inFlight]);
    assert.equal(values.adlar_cop, undefined);
  } finally {
    finishWrite();
    await inFlight;
  }

  assert.equal(store.latest_cop_measurement, undefined);
  assert.equal(values.adlar_cop, undefined);
  device.setStoreValue = setStoreValue;
  await running.processSnapshot(measurement, set);
  assert.equal(values.adlar_cop, store.latest_cop_measurement.diagnostic.acceptedCOP);
});
