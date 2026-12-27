/**
 * Oil return (v3.19.0): the two-measurement rule, the status bit, and the sensor and Flow cards.
 */

'use strict';

const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'homey') return { Device: class {} };
  return originalLoad.call(this, request, parent, isMain);
};

const { OilReturnTracker } = require('../../.homeybuild/lib/shared/oil-return-tracker');
const { Adlar2ModbusService } = require('../../.homeybuild/lib/modbus/protocol/adlar2-modbus-service');
const { POLL_GROUP_FAST, POLL_GROUP_SUPERFAST } = require('../../.homeybuild/lib/modbus/protocol/adlar-modbus-registers');
const ModbusDevice = require('../../.homeybuild/drivers/intelligent-heatpump-modbus/device');

Module._load = originalLoad;

const ROOT = path.join(__dirname, '..', '..');
const STATE = 'adlar_state_oil_return';
const STARTED = 'oil_return_started';
const STOPPED = 'oil_return_stopped';
const MINUTE = 60 * 1000;

function tracker() {
  const events = [];
  const instance = new OilReturnTracker({ show: (active) => events.push(active), trigger: (id) => events.push(id) });
  let now = 0;
  return {
    events,
    measure: (values, step = 5000) => {
      for (const value of values) {
        now += step;
        instance.observe(value, MINUTE, now);
      }
    },
  };
}

test('a start and a stop need two equal measurements in a row', () => {
  const { events, measure } = tracker();
  measure([false, false, true, false, true, false]);
  assert.deepEqual(events, [false]);
  measure([true, true, true]);
  assert.deepEqual(events, [false, true, STARTED]);
  measure([false, true, true]);
  assert.equal(events.length, 3);
  measure([false, false, false]);
  assert.deepEqual(events, [false, true, STARTED, false, STOPPED]);
});

test('the first state only sets the sensor, also when the first measurement is wrong', () => {
  const running = tracker();
  running.measure([true, true]);
  assert.deepEqual(running.events, [true]);
  const wrong = tracker();
  wrong.measure([true, false, false]);
  assert.deepEqual(wrong.events, [false]);
});

test('a gap in the measurements starts no Flow; a short one keeps the state', () => {
  const { events, measure } = tracker();
  measure([false, false, true, true]);
  events.length = 0;
  measure([false], 10 * MINUTE);
  measure([false]);
  assert.deepEqual(events, [false]);
  measure([true], 50 * 1000);
  measure([true]);
  assert.deepEqual(events, [false, true, STARTED]);
  measure([false], -MINUTE); // clock set back
  measure([false]);
  assert.deepEqual(events, [false, true, STARTED, false]);
});

test('the status bit of the protocol', () => {
  const status = (Service, address, value) => {
    const service = new Service({ transport: { host: '127.0.0.1' } });
    service.tcp.cache.set(address, value);
    return service.getSnapshot().status;
  };
  assert.equal(status(Adlar2ModbusService, 0x0000, 0x4010).oilReturn, true);
  assert.equal(status(Adlar2ModbusService, 0x0000, 0x410F).oilReturn, false);
});

test('only poll groups that read the status register count as a new measurement', () => {
  for (const { reads } of [POLL_GROUP_SUPERFAST, POLL_GROUP_FAST]) assert.ok(reads.some(({ start }) => start === 0));
});

const FAST_COUNTS = { modbus: true };
for (const [driver, Device] of [['modbus', ModbusDevice]]) {
  const create = (triggered, settings = {}) => {
    const values = {};
    const quiet = () => {};
    const device = Object.assign(new Device(), {
      homey: { flow: { getDeviceTriggerCard: (id) => ({ trigger: async (target) => triggered.push([id, target]) }) } },
      logger: {
        debug: quiet, info: quiet, warn: (...args) => assert.fail(args.join(' ')), error: (...args) => assert.fail(args.join(' ')),
      },
      getSettings: () => settings,
      getSetting: () => null,
      hasCapability: (id) => id === STATE,
      getCapabilityValue: () => null,
      setCapabilityValue: async (id, value) => {
        values[id] = value;
      },
    });
    const measure = (sourcePollGroup, ...states) => {
      for (const oilReturn of states) {
        mock.timers.tick(1000 * (settings.poll_superfast_s ?? 5));
        device.applyModbusSnapshot({
          sourcePollGroup, control: {}, power: {}, sensors: {}, version: {}, status: { activeFaults: [], oilReturn },
        });
      }
    };
    return { device, values, measure };
  };
  const withClock = (body) => () => {
    mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 1) });
    try {
      body();
    } finally {
      mock.timers.reset();
    }
  };

  test(`${driver}: sets the sensor and starts the Flow of the right device`, withClock(() => {
    const triggered = [];
    const one = create(triggered);
    const other = create(triggered);
    for (const { measure } of [one, other]) measure('superfast', false, false);
    one.measure('superfast', true);
    assert.deepEqual([one.values[STATE], triggered.length], [false, 0]);
    one.measure('superfast', true);
    assert.deepEqual([one.values[STATE], other.values[STATE]], [true, false]);
    assert.equal(triggered.length, 1);
    assert.equal(triggered[0][0], STARTED);
    assert.equal(triggered[0][1], one.device);
  }));

  test(`${driver}: a repeated old value is not a second measurement`, withClock(() => {
    const triggered = [];
    const { values, measure } = create(triggered);
    measure('superfast', false, false, true);
    measure('medium', true);
    measure('manual', true);
    measure(undefined, true);
    assert.equal(values[STATE], false);
    measure('fast', true);
    assert.equal(values[STATE], FAST_COUNTS[driver]);
  }));

  test(`${driver}: also works with a slow poll interval`, withClock(() => {
    const triggered = [];
    const { measure } = create(triggered, { poll_superfast_s: 60, poll_fast_s: 60 });
    measure('superfast', false, false, true, true, false, false);
    assert.deepEqual(triggered.map(([id]) => id), [STARTED, STOPPED]);
  }));
}

test('the sensor and the Flow cards belong to the driver', () => {
  const read = (...parts) => JSON.parse(fs.readFileSync(path.join(ROOT, ...parts), 'utf8'));
  assert.ok(read('drivers/intelligent-heatpump-modbus/driver.compose.json').capabilities.includes(STATE));
  for (const file of [`triggers/${STARTED}`, `triggers/${STOPPED}`, 'conditions/oil_return_active']) {
    assert.equal(read('.homeycompose/flow', `${file}.json`).args[0].filter, 'driver_id=intelligent-heatpump-modbus');
  }
  const source = fs.readFileSync(path.join(ROOT, 'lib/modbus/services/flow-card-manager-service.ts'), 'utf8');
  assert.ok(source.includes("getConditionCard('oil_return_active')"));
});
