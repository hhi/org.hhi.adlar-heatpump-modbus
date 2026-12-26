/* eslint-disable max-classes-per-file -- the 'homey' test double needs two empty classes */
/**
 * Register 0x0041 is the fan frequency in Hz.
 */

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const { SENSOR_REGISTERS } = require('../../.homeybuild/lib/modbus/protocol/adlar-modbus-registers');
const { ModbusCOPService } = require('../../.homeybuild/lib/modbus/services/modbus-cop-service');
const { DashboardService } = require('../../.homeybuild/lib/modbus/services/dashboard-service');
const manifest = require('../../drivers/intelligent-heatpump-modbus/driver.compose.json');

const APP_DIR = path.join(__dirname, '..', '..');

const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'homey') return { Device: class {}, App: class {} };
  return originalLoad.call(this, request, parent, isMain);
};
const DeviceClass = require('../../.homeybuild/drivers/intelligent-heatpump-modbus/device');

Module._load = originalLoad;

test('the COP estimate gets the fan frequency unchanged', () => {
  assert.equal(SENSOR_REGISTERS.fanRunningSpeed.unit, 'Hz');
  const service = Object.create(ModbusCOPService.prototype);
  service.device = { getCapabilityValue: () => null, hasCapability: () => false, getSetting: () => null };
  service.isExternalCapabilityFresh = () => false;
  const data = service.gatherDeviceDataSources({
    sensors: { fanSpeed: { value: 34, unit: 'Hz' } },
    power: { inputPowerKw: 0, derivedPowerKw: 0 },
    status: {},
    control: {},
  });
  assert.equal(data.fanMotorFrequency, 34);
});

test('the dashboard uses the fan title and unit of the driver', () => {
  const fan = new DashboardService({
    appDir: APP_DIR, publicDir: path.join(APP_DIR, 'public'), logger: () => {}, port: 0,
  })._getCapabilityMeta().get('adlar_fan_speed');
  assert.equal(fan.title, 'Fan frequency');
  assert.equal(fan.unit, 'Hz');
});

function fakeDevice(options, { fail = false } = {}) {
  const writes = [];
  const device = Object.create((DeviceClass.default ?? DeviceClass).prototype);
  Object.assign(device, {
    driver: { manifest },
    logger: { info() {}, warn() {} },
    hasCapability: () => true,
    getCapabilityOptions() {
      if (!options) throw new Error('no options');
      return options;
    },
    async setCapabilityOptions(id, next) {
      if (fail) throw new Error('refused');
      writes.push(id);
      options = next;
    },
  });
  return { device, writes, options: () => options };
}

test('an existing device gets the Hz label once and keeps its other options', async () => {
  for (const initial of [undefined, {}, { units: 'RPM', custom: 1 }]) {
    const fake = fakeDevice(initial);
    await fake.device._migrateFanUnit();
    await fake.device._migrateFanUnit();
    assert.deepEqual(fake.writes, ['adlar_fan_speed']);
    assert.equal(fake.options().units.nl, 'Hz');
    assert.equal(fake.options().title.nl, 'Ventilatorfrequentie');
    assert.equal(fake.options().custom, initial?.custom);
  }
});

test('a refused option write does not stop the device', async () => {
  await fakeDevice({}, { fail: true }).device._migrateFanUnit();
});

test('an existing device gets the new name of the buffer sensor once', async () => {
  const capability = 'measure_temperature.buffer_tank';
  for (const initial of [undefined, {}, { title: { nl: 'Buffervat temperatuur' }, custom: 1 }]) {
    const fake = fakeDevice(initial);
    await fake.device._migrateBufferSensorTitle();
    await fake.device._migrateBufferSensorTitle();
    assert.deepEqual(fake.writes, [capability]);
    assert.deepEqual(fake.options().title, manifest.capabilitiesOptions[capability].title);
    assert.equal(fake.options().title.nl, 'Buffersensor (T10)');
    assert.equal(fake.options().custom, initial?.custom);
  }
  await fakeDevice({}, { fail: true }).device._migrateBufferSensorTitle();
});
