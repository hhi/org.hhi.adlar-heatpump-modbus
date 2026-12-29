/* eslint-disable import/prefer-default-export */
/* eslint-disable import/no-unresolved */
/* eslint-disable node/no-missing-import */
/* eslint-disable import/extensions */
import Homey from 'homey';
import { COPDiagnostic, describeCOP } from '../../shared/cop-diagnostics';
import { DeviceConstants } from '../constants';
import { DataSnapshot } from '../protocol/adlar2-modbus-service';
import {
  COPCalculator,
  type COPCalculationResult,
  type COPDataSources,
} from '../../shared/services/cop-calculator';
import { RollingCOPCalculator, toCOPSample } from '../../shared/services/rolling-cop-calculator';
import {
  HeatMeter, THERMAL_POWER, heatToWaterW, thermalPowerSensorValue,
} from '../../shared/water-heat';
import { formatCopMethodDisplay } from '../../shared/utils/cop-method-display';
import { SCOPCalculator, type COPMeasurement } from './scop-calculator';

type CapabilitySetter = (capability: string, value: unknown) => void;
type COPStoreKey = 'latest_cop_measurement' | 'rolling_cop_data' | 'scop_data';

interface ModbusCOPServiceOptions {
  isExternalCapabilityFresh?: (capabilityId: string) => boolean;
  /** Heat to the water since the previous measurement in Wh; negative while defrosting. */
  onHeat?: (heatWh: number) => void;
  device: Homey.Device;
  logger?: (message: string, ...args: unknown[]) => void;
}

const COP_CAPABILITY_UPDATE_INTERVAL_MS = 5 * 60 * 1000;
const MIN_ROLLING_GAP_MS = 60 * 1000;
const SCOP_MEASUREMENT_INTERVAL_MS = 60 * 60 * 1000;
const SINGLE_PHASE_POWER_MODULE = 1;
const THREE_PHASE_POWER_MODULE = 2;

const SCOP_SUPPORTED_METHODS = new Set<COPMeasurement['method']>([
  'direct_thermal',
  'power_module',
  'power_estimation',
  'refrigerant_circuit',
  'carnot_estimation',
  'valve_correlation',
  'temperature_difference',
]);

export class ModbusCOPService {
  private readonly device: Homey.Device;
  private readonly isExternalCapabilityFresh: (capabilityId: string) => boolean;
  private readonly logger: (message: string, ...args: unknown[]) => void;
  private readonly rollingCOP: RollingCOPCalculator;
  private readonly heatMeter: HeatMeter;
  private readonly scopCalc: SCOPCalculator;
  private lastCapabilityUpdateMs = 0;
  private diagnostic: COPDiagnostic | null = null;
  private readonly pendingCOPData = new Map<COPStoreKey, object>();
  private copStoreWrite = Promise.resolve();
  private snapshotGeneration = 0;
  private stopped = false;

  public getCOPDiagnostic(): COPDiagnostic | null {
    return this.diagnostic;
  }

  private lastScopMeasurementMs = 0;

  constructor(options: ModbusCOPServiceOptions) {
    this.device = options.device;
    this.isExternalCapabilityFresh = options.isExternalCapabilityFresh ?? (() => true);
    this.logger = options.logger || (() => {});
    this.rollingCOP = new RollingCOPCalculator({
      logger: this.logger,
      device: {
        triggerFlowCard: (cardId, tokens, state) => this.triggerFlowCard(cardId, tokens, state),
        getCapabilityValue: (capability) => this.device.getCapabilityValue(capability),
      },
    });
    this.heatMeter = new HeatMeter(options.onHeat ?? (() => {}));
    this.scopCalc = new SCOPCalculator(this.device);
  }

  public getRollingCOPCalculator(): RollingCOPCalculator {
    return this.rollingCOP;
  }

  public async restore(): Promise<void> {
    try {
      const rollingData = await this.device.getStoreValue('rolling_cop_data');
      if (rollingData) {
        this.rollingCOP.importData(rollingData);
        this.logger('Restored rolling COP data');
      }

      const latest = this.device.getStoreValue('latest_cop_measurement');
      if (latest?.diagnostic?.quality === 'valid') this.diagnostic = latest.diagnostic;

      const scopData = await this.device.getStoreValue('scop_data');
      if (scopData) {
        this.scopCalc.importData(scopData);
        this.logger('Restored SCOP data');
      }
    } catch (error) {
      this.logger('Failed to restore COP data:', (error as Error).message);
    }
  }

  /** On shutdown: also store the totals since the last 5-minute update. */
  public save(): Promise<void> {
    this.queueRollingCOP();
    return this.writePendingData();
  }

  private queueRollingCOP(): void {
    if (this.stopped || !this.rollingCOP.hasUnsavedData()) return;
    this.pendingCOPData.set('rolling_cop_data', this.rollingCOP.exportData());
  }

  private writePendingData(): Promise<void> {
    if (!this.pendingCOPData.size || this.stopped) return this.copStoreWrite;

    // A previous write may finish after a new sample. Only retire the value it wrote.
    this.copStoreWrite = this.copStoreWrite.then(async () => {
      await Promise.all([...this.pendingCOPData].map(async ([key, value]) => {
        try {
          await this.device.setStoreValue(key, value);
          if (this.pendingCOPData.get(key) === value) this.pendingCOPData.delete(key);
        } catch (error) {
          this.logger(`Failed to save ${key}:`, error);
        }
      }));
    });
    return this.copStoreWrite;
  }

  public destroy(): void {
    this.stopped = true;
    this.pendingCOPData.clear();
    this.rollingCOP.destroy();
    this.scopCalc.destroy();
  }

  public async processSnapshot(snap: DataSnapshot, set: CapabilitySetter): Promise<void> {
    if (this.stopped) return;
    const generation = ++this.snapshotGeneration;
    const data = this.gatherDeviceDataSources(snap);
    this.updateThermalPower(data, snap, set);
    // An explicit zero from an external meter must not fall through to an internal estimate.
    if (data.electricalPower === 0) {
      this.diagnostic = describeCOP({ cop: 0, method: 'insufficient_data', isOutlier: false }, data);
      set('adlar_cop', null);
      set('adlar_cop_method', formatCopMethodDisplay({
        cop: 0, method: 'insufficient_data', confidence: 'low', isOutlier: false,
      }, (key) => this.device.homey.__(key)));
      this.rollingCOP.addSample(null, this.maxRollingGapMs());
      this.maybeUpdateRollingCOPCapabilities(set);
      await this.writePendingData();
      return;
    }
    const maxCOP = this.device.getSetting('cop_max_threshold');
    const result = COPCalculator.calculateCOP(data, {
      enableOutlierDetection: true,
      customOutlierThresholds: {
        minCOP: DeviceConstants.MIN_VALID_COP,
        maxCOP: typeof maxCOP === 'number' && maxCOP >= 4 && maxCOP <= 12 ? maxCOP : DeviceConstants.MAX_VALID_COP,
      },
    });
    const diagnostic = describeCOP(result, data);
    this.rollingCOP.addSample(toCOPSample(result, data), this.maxRollingGapMs());
    this.maybeUpdateRollingCOPCapabilities(set);
    const methodDisplay = formatCopMethodDisplay(result, (key) => this.device.homey.__(key));

    if (diagnostic.quality === 'valid') {
      this.addCOPMeasurement(result, data, snap, diagnostic);
      await this.writePendingData();
      if (this.stopped || generation !== this.snapshotGeneration
        || this.pendingCOPData.has('latest_cop_measurement')) return;
      this.diagnostic = diagnostic;
      set('adlar_cop', Number(result.cop.toFixed(2)));
      set('adlar_cop_method', methodDisplay);
      return;
    }

    this.diagnostic = diagnostic;
    set('adlar_cop', diagnostic.acceptedCOP);
    set('adlar_cop_method', methodDisplay);
    await this.writePendingData();
  }

  private updateThermalPower(data: COPDataSources, snap: DataSnapshot, set: CapabilitySetter): void {
    this.heatMeter.measure(heatToWaterW(data, snap.status.compressorOn), this.maxRollingGapMs());
    const power = thermalPowerSensorValue(data, snap.status.compressorOn && !snap.status.defrosting);
    if (this.device.hasCapability(THERMAL_POWER) && this.device.getCapabilityValue(THERMAL_POWER) !== power) {
      set(THERMAL_POWER, power);
    }
  }

  private gatherDeviceDataSources(snap: DataSnapshot): COPDataSources {
    const { sensors } = snap;
    const externalPower = (this.isExternalCapabilityFresh('adlar_external_power') ? this.getNumberCapability('adlar_external_power') : undefined);
    const externalFlow = (this.isExternalCapabilityFresh('adlar_external_flow') ? this.getNumberCapability('adlar_external_flow') : undefined);
    const externalAmbient = this.getNumberCapability('adlar_external_ambient');

    const internalPowerW = this.firstPositive(
      snap.power.inputPowerKw * 1000,
      snap.power.derivedPowerKw * 1000,
      sensors.unitPower?.value !== undefined ? sensors.unitPower.value * 1000 : undefined,
    );

    const voltageA = this.firstPositive(sensors.unitVoltage?.value, sensors.acVoltage?.value);
    const currentA = this.firstPositive(sensors.unitCurrent?.value, sensors.acCurrent?.value);
    const voltageB = this.firstPositive(sensors.bPhaseVoltage?.value);
    const currentB = this.firstPositive(sensors.bPhaseCurrent?.value);
    const voltageC = this.firstPositive(sensors.cPhaseVoltage?.value);
    const currentC = this.firstPositive(sensors.cPhaseCurrent?.value);

    return {
      electricalPower: externalPower !== undefined && externalPower >= 0 ? externalPower : internalPowerW,
      waterFlowRate: this.firstPositive(externalFlow, sensors.waterFlow?.value),
      inletTemperature: sensors.inletT6?.value,
      outletTemperature: sensors.outletT7?.value,
      compressorFrequency: sensors.compRunningFreq?.value,
      ambientTemperature: this.firstDefined(externalAmbient, sensors.ambientT1?.value),
      fanMotorFrequency: sensors.fanSpeed?.value,
      highPressureTemperature: sensors.hpSatTemp?.value,
      lowPressureTemperature: sensors.lpSatTemp?.value,
      suctionTemperature: sensors.suctionT4?.value,
      dischargeTemperature: sensors.exhaustT5?.value,
      economizerInletTemperature: sensors.econInT8?.value,
      economizerOutletTemperature: sensors.econOutT9?.value,
      eevPulseSteps: sensors.eevStep?.value,
      eviPulseSteps: sensors.eviStep?.value,
      powerModuleType: this.inferPowerModuleType(internalPowerW, voltageB, currentB, voltageC, currentC),
      voltageA,
      currentA,
      voltageB,
      currentB,
      voltageC,
      currentC,
      internalPower: internalPowerW,
      isDefrosting: snap.status.defrosting,
      systemMode: snap.control.modeName,
    };
  }

  private addCOPMeasurement(result: COPCalculationResult, data: COPDataSources, snap: DataSnapshot, diagnostic: COPDiagnostic): void {
    const now = diagnostic.timestamp;
    const { ambientTemperature } = data;
    const { method } = result;
    const point = {
      timestamp: now,
      cop: result.cop,
      method,
      confidence: result.confidence,
      electricalPower: data.electricalPower,
      thermalOutput: result.calculationDetails?.thermalOutput,
      ambientTemperature,
    };
    // The displayed measurement is stored every time, the averages every 5 minutes
    this.pendingCOPData.set('latest_cop_measurement', { point, diagnostic });

    if (!SCOP_SUPPORTED_METHODS.has(method as COPMeasurement['method'])) return;
    // SCOP places every day in an outdoor temperature bin: without one there is nothing to place
    if (ambientTemperature === null || ambientTemperature === undefined) return;
    if (now - this.lastScopMeasurementMs < SCOP_MEASUREMENT_INTERVAL_MS) return;
    this.lastScopMeasurementMs = now;

    const compressorFrequency = snap.sensors.compRunningFreq?.value ?? 0;
    const measurement: COPMeasurement = {
      cop: result.cop,
      method: method as COPMeasurement['method'],
      timestamp: now,
      ambientTemperature,
      loadRatio: Math.min(1, compressorFrequency / 60),
      confidence: result.confidence,
    };
    if (this.scopCalc.addCOPMeasurement(measurement)) {
      this.pendingCOPData.set('scop_data', this.scopCalc.exportData());
    }
  }

  private maybeUpdateRollingCOPCapabilities(set: CapabilitySetter): void {
    const now = Date.now();
    if (now - this.lastCapabilityUpdateMs < COP_CAPABILITY_UPDATE_INTERVAL_MS) return;
    this.lastCapabilityUpdateMs = now;

    // An average that is not available (yet) is unknown, not the last known value
    const daily = this.rollingCOP.getDailyCOP();
    const monthly = this.rollingCOP.getMonthlyCOP();
    const trend = this.rollingCOP.getTrendAnalysis();
    set('adlar_cop_daily', daily?.averageCOP ?? null);
    set('adlar_cop_weekly', this.rollingCOP.getWeeklyCOP()?.averageCOP ?? null);
    set('adlar_cop_monthly', monthly?.averageCOP ?? null);
    set('adlar_cop_trend', trend?.trend ?? null);
    this.rollingCOP.checkAndTriggerTrendChange(trend);
    this.rollingCOP.checkAndTriggerCOPChanges(daily?.averageCOP, monthly?.averageCOP);
    this.queueRollingCOP();

    const scopResult = this.scopCalc.calculateSCOP();
    if (scopResult) {
      set('adlar_scop', Number(scopResult.scop.toFixed(2)));
      set('adlar_scop_quality', scopResult.dataQuality);
    }
  }

  /** A measurement counts until the next one; a longer interval set by the user is not a gap. */
  private maxRollingGapMs(): number {
    const interval = Number(this.device.getSetting('poll_superfast_s'));
    return Math.max(MIN_ROLLING_GAP_MS, interval > 0 ? interval * 2000 : 0);
  }

  private inferPowerModuleType(
    internalPowerW: number | undefined,
    voltageB: number | undefined,
    currentB: number | undefined,
    voltageC: number | undefined,
    currentC: number | undefined,
  ): number {
    if (voltageB && currentB && voltageC && currentC) return THREE_PHASE_POWER_MODULE;
    if (internalPowerW && internalPowerW > 0) return SINGLE_PHASE_POWER_MODULE;
    return 0;
  }

  private getNumberCapability(capability: string): number | undefined {
    if (!this.device.hasCapability(capability)) return undefined;
    const value = this.device.getCapabilityValue(capability);
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  }

  private firstPositive(...values: Array<number | undefined>): number | undefined {
    return values.find((value) => value !== undefined && Number.isFinite(value) && value > 0);
  }

  private firstDefined(...values: Array<number | undefined>): number | undefined {
    return values.find((value) => value !== undefined && Number.isFinite(value));
  }

  private async triggerFlowCard(
    cardId: string,
    tokens: Record<string, unknown>,
    state?: Record<string, unknown>,
  ): Promise<void> {
    const triggerDevice = this.device as unknown as {
      triggerFlowCard?: (id: string, cardTokens: Record<string, unknown>, cardState?: Record<string, unknown>) => Promise<void>;
    };
    if (typeof triggerDevice.triggerFlowCard === 'function') {
      await triggerDevice.triggerFlowCard(cardId, tokens, state);
    }
  }
}
