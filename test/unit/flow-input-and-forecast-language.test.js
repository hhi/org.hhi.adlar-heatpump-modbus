/**
 * Three corrections of 3.18.0, on the compiled code and the real texts:
 * - a decimal comma in a Flow card text field is no longer cut off (21,5 became 21),
 * - the advice based on the weather forecast appears in the language of Homey,
 * - the German Flow cards name the inlet Rücklauf and the outlet Vorlauf, as the sensors do.
 */

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

class HomeyBase {}

const loadModule = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'homey') return { Device: HomeyBase, Driver: HomeyBase, App: HomeyBase };
  return loadModule.call(this, request, parent, isMain);
};

const ROOT = path.join(__dirname, '..', '..');
const { parseFlowNumber } = require('../../.homeybuild/lib/shared/utils/flow-number');
const { WeatherForecastService } = require('../../.homeybuild/lib/shared/services/weather-forecast-service');

const CURVE = '< 21.2 : 10, default : 20';

function flowCards() {
  const listeners = {};
  const card = (id) => ({
    registerRunListener: (fn) => {
      listeners[id] = fn;
      return { unregister() {} };
    },
  });
  return {
    listeners,
    flow: { getActionCard: card, getConditionCard: card, getDeviceTriggerCard: card },
  };
}

async function driverCards() {
  const { FlowCardManagerService } = require('../../.homeybuild/lib/modbus/services/flow-card-manager-service');
  const { listeners, flow } = flowCards();
  const received = [];
  const adaptiveControl = {
    receiveExternalTemperature: async (value) => {
      received.push(value);
    },
  };
  const device = { homey: { flow }, serviceCoordinator: { getAdaptiveControl: () => adaptiveControl } };
  const service = Object.create(FlowCardManagerService.prototype);
  Object.assign(service, { device, logger() {}, flowCardListeners: new Map() });
  await service.registerExternalDataActionCards();
  await service.registerUtilityActionCards();
  return { device, listeners, received };
}

test('a number from a text field keeps its decimals with a point and with a comma', () => {
  const cases = [
    ['21,5', 21.5], ['21.5', 21.5], ['-3,5', -3.5], [' 21,5 ', 21.5], ['21', 21], [21.5, 21.5], ['0', 0], ['21,5 °C', 21.5],
  ];
  for (const [input, expected] of cases) assert.equal(parseFlowNumber(input), expected, String(input));
  for (const invalid of ['', 'abc', ',']) assert.ok(Number.isNaN(parseFlowNumber(invalid)), invalid);
});

test('the indoor temperature card passes on 21,5 as 21.5', async () => {
  const { device, listeners, received } = await driverCards();
  const run = listeners.receive_external_indoor_temperature;
  for (const value of ['21,5', '21.5', 21.5]) await run({ device, temperature_value: value });
  assert.deepEqual(received, [21.5, 21.5, 21.5]);
  await assert.rejects(run({ device, temperature_value: 'warm' }), /valid number/);
  assert.equal(received.length, 3);
});

test('the curve cards calculate the same with a comma as with a point', async () => {
  const { listeners } = await driverCards();
  const curve = listeners.calculate_curve_value;
  // Cut off to 21 the value would fall below 21.2
  assert.equal((await curve({ input_value: '21,5', curve: CURVE })).result_value, 20);
  assert.equal((await curve({ input_value: '21,1', curve: CURVE })).result_value, 10);

  const heatingCurve = listeners.calculate_linear_heating_curve;
  const args = { reference_temp: 55, slope_grade: -5 };
  const comma = await heatingCurve({ ...args, outdoor_temp: '-3,4' });
  assert.deepEqual(comma, await heatingCurve({ ...args, outdoor_temp: -3.4 }));
  assert.notDeepEqual(comma, await heatingCurve({ ...args, outdoor_temp: -3 }));
});

function adviceIn(language, temperatures) {
  const texts = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', `${language}.json`), 'utf8'));
  const translate = (key, values = {}) => {
    const text = key.split('.').reduce((node, part) => node?.[part], texts);
    assert.equal(typeof text, 'string', `${language}: ${key}`);
    return Object.entries(values).reduce((out, [name, value]) => out.replaceAll(`__${name}__`, String(value)), text);
  };
  const service = new WeatherForecastService({ device: { homey: { __: translate } } });
  service.forecast = { hourly: temperatures.map((temperature, hour) => ({ hour, temperature })) };
  service.isDelayFeasible = () => true;
  return service.calculateAdvice(temperatures[0]);
}

test('the forecast advice appears in the language of Homey, with the same numbers', () => {
  const situations = { rising: [0, 0, 10, 10], dropping: [10, 10, 0, 0], stable: [5, 5, 5, 5] };
  const start = {
    nl: { rising: 'Wacht 2u, ', dropping: 'Verwarm nú, over 2u ', stable: 'Geen forecast-voordeel' },
    en: { rising: 'Wait 2h, ', dropping: 'Heat now, ', stable: 'No benefit from the forecast' },
    de: { rising: '2 Std. warten, ', dropping: 'Jetzt heizen, in 2 Std. ', stable: 'Kein Vorteil laut Prognose' },
    fr: { rising: 'Attendre 2 h, ', dropping: 'Chauffer maintenant, ', stable: 'Aucun avantage selon les prévisions' },
  };
  for (const [trend, temperatures] of Object.entries(situations)) {
    for (const [language, expected] of Object.entries(start)) {
      const advice = adviceIn(language, temperatures);
      assert.equal(advice.trend, trend);
      assert.ok(advice.adviceText.startsWith(expected[trend]), `${language}: ${advice.adviceText}`);
      assert.ok(!advice.adviceText.includes('__'), advice.adviceText);
      if (trend !== 'stable') assert.match(advice.adviceText, new RegExp(`\\b${Math.abs(advice.pctSavings)} ?%`));
    }
  }
  const { pctSavings } = adviceIn('nl', situations.rising);
  assert.equal(adviceIn('nl', situations.rising).adviceText, `Wacht 2u, ${pctSavings}% zuiniger bij 10°C`);
});

test('German Flow cards: inlet is Rücklauf, outlet is Vorlauf', () => {
  const dir = path.join(ROOT, '.homeycompose', 'flow', 'triggers');
  const files = fs.readdirSync(dir).filter((file) => /^(in|out)let_temperature_(value_)?changed/.test(file));
  assert.equal(files.length, 4);
  for (const file of files) {
    const [right, wrong] = file.startsWith('inlet') ? ['Rücklauftemperatur', 'Vorlauftemperatur'] : ['Vorlauftemperatur', 'Rücklauftemperatur'];
    const card = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    const texts = [card.title, card.hint, ...(card.titleFormatted ? [card.titleFormatted] : []), ...card.tokens.map(({ title }) => title)];
    assert.ok(card.title.de.includes(right) && card.hint.de.includes(right), file);
    for (const { de } of texts) assert.ok(!de.includes(wrong), `${file}: ${de}`);
  }
});
