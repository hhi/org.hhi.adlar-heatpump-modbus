/* eslint-disable import/no-unresolved */
/* eslint-disable node/no-missing-import */
/* eslint-disable import/extensions */
import { App } from 'homey';
import { registerEnergyFlowThresholds } from './lib/shared/energy-flow-thresholds';
import { registerPowerThresholdTrigger } from './lib/shared/power-threshold-monitor';
import enableDebugInspector from './app-debug';
import { SelfHealingRegistry } from './lib/shared/self-healing-registry';
import { Logger, LogLevel } from './lib/shared/logger';
import { DashboardService } from './lib/modbus/services/dashboard-service';
import { LiveOperationWidgetState as ModbusLiveOperationWidgetState } from './lib/modbus/services/widget-state-service';
import { LiveOperationWidgetEmptyState } from './lib/shared/widget-state-common';

const DEFAULT_DASHBOARD_PORT = 8090;
const ADLAR_DRIVER_ID = 'intelligent-heatpump-modbus';

type LiveOperationWidgetState = ModbusLiveOperationWidgetState | LiveOperationWidgetEmptyState;

interface LiveOperationWidgetDevice {
  getData(): unknown;
  getLiveOperationWidgetState?: () => LiveOperationWidgetState;
}

class MyApp extends App {

  // Self-healing registry for automatic error recovery
  private selfHealing!: SelfHealingRegistry;

  // Structured logger with configurable log levels
  private logger!: Logger;

  // Local HTTP dashboard server (ADR-041a)
  private _dashboard: DashboardService | null = null;
  private _dashboardPort = DEFAULT_DASHBOARD_PORT;

  get dashboard(): DashboardService | null {
    return this._dashboard;
  }

  getAdlarLiveOperationWidgetState(deviceId?: string): LiveOperationWidgetState {
    const devices = this._getAdlarDevices();
    if (devices.length === 0) {
      return { ok: false, messageCode: 'no_device' };
    }

    const device = this._findAdlarDevice(devices, deviceId) ?? devices[0];
    if (typeof device.getLiveOperationWidgetState !== 'function') {
      throw new Error('Selected device does not support the live operation widget.');
    }

    return device.getLiveOperationWidgetState();
  }

  private _getAdlarDevices(): LiveOperationWidgetDevice[] {
    try {
      return this.homey.drivers
        .getDriver(ADLAR_DRIVER_ID)
        .getDevices() as LiveOperationWidgetDevice[];
    } catch {
      return [];
    }
  }

  private _findAdlarDevice(
    devices: LiveOperationWidgetDevice[],
    deviceId?: string,
  ): LiveOperationWidgetDevice | null {
    if (!deviceId) return null;

    return devices.find((device) => {
      const record = device as unknown as Record<string, unknown>;
      const data = device.getData() as Record<string, unknown>;
      const candidates = [
        record.id,
        record._id,
        data.id,
      ];
      return candidates.some((candidate) => String(candidate) === deviceId);
    }) ?? null;
  }

  async setDashboardPort(port: number): Promise<void> {
    const nextPort = Number.isInteger(port) && port >= 1 && port <= 65535
      ? port
      : DEFAULT_DASHBOARD_PORT;

    if (this._dashboard && this._dashboardPort === nextPort) {
      return;
    }

    if (this._dashboard) {
      await this._dashboard.destroy();
      this._dashboard = null;
    }

    this._dashboardPort = nextPort;
    this._dashboard = new DashboardService({
      appDir: __dirname,
      logger: (msg, ...args) => this.logger.info(String(msg), ...args),
      port: this._dashboardPort,
    });
    await this._dashboard.start();
  }

  /**
   * Override Homey's log() method to route through Logger
   */
  log(message?: unknown, ...args: unknown[]): void {
    if (this.logger) {
      this.logger.info(String(message ?? ''), ...args);
    } else {
      super.log(message, ...args);
    }
  }

  /**
   * Override Homey's error() method to route through Logger
   */
  error(message?: unknown, ...args: unknown[]): void {
    if (this.logger) {
      this.logger.error(String(message ?? ''), ...args);
    } else {
      super.error(message, ...args);
    }
  }

  private scopedFeature(featureName: string, args?: unknown): string {
    const driverId = (args as { device?: { driver?: { id?: string } } } | undefined)
      ?.device?.driver?.id;
    return driverId ? `${featureName}:${driverId}` : featureName;
  }

  /**
   * Run listeners for the daily and monthly COP cards: the condition and threshold in the card
   * decide whether a flow starts. Registered once per app, not per device.
   */
  private registerCopTriggerRunListeners(): void {
    // Daily COP Efficiency Changed
    const dailyCOPCard = this.homey.flow.getDeviceTriggerCard('daily_cop_efficiency_changed');
    dailyCOPCard.registerRunListener(async (args, state) => {
      const featureName = 'daily_cop_efficiency_changed';
      try {
        if (!this.selfHealing.isFeatureEnabled(this.scopedFeature(featureName, args))) return true;

        if (!state?.condition || typeof state?.cop_value !== 'number') {
          this.error(`${featureName}: Invalid state`, { state });
          this.selfHealing.trackError(this.scopedFeature(featureName, args), { error: 'Invalid state', state });
          return false;
        }
        if (!args?.condition || typeof args?.threshold !== 'number') {
          this.error(`${featureName}: Invalid args`, { args });
          this.selfHealing.trackError(this.scopedFeature(featureName, args), { error: 'Invalid args', args });
          return false;
        }

        const userCondition = args.condition;
        const userThreshold = args.threshold;
        const currentCOP = state.cop_value;
        const triggerCondition = state.condition;

        if (userCondition === 'above') {
          return triggerCondition === 'above' && currentCOP >= userThreshold;
        }
        return triggerCondition === 'below' && currentCOP <= userThreshold;
      } catch (error) {
        this.error(`${featureName} runListener error:`, error);
        this.selfHealing.trackError(this.scopedFeature(featureName, args), { error });
        return false;
      }
    });

    // Monthly COP Efficiency Changed
    const monthlyCOPCard = this.homey.flow.getDeviceTriggerCard('monthly_cop_efficiency_changed');
    monthlyCOPCard.registerRunListener(async (args, state) => {
      const featureName = 'monthly_cop_efficiency_changed';
      try {
        if (!this.selfHealing.isFeatureEnabled(this.scopedFeature(featureName, args))) return true;

        if (!state?.condition || typeof state?.cop_value !== 'number') {
          this.error(`${featureName}: Invalid state`, { state });
          this.selfHealing.trackError(this.scopedFeature(featureName, args), { error: 'Invalid state', state });
          return false;
        }
        if (!args?.condition || typeof args?.threshold !== 'number') {
          this.error(`${featureName}: Invalid args`, { args });
          this.selfHealing.trackError(this.scopedFeature(featureName, args), { error: 'Invalid args', args });
          return false;
        }

        const userCondition = args.condition;
        const userThreshold = args.threshold;
        const currentCOP = state.cop_value;
        const triggerCondition = state.condition;

        if (userCondition === 'above') {
          return triggerCondition === 'above' && currentCOP >= userThreshold;
        }
        return triggerCondition === 'below' && currentCOP <= userThreshold;
      } catch (error) {
        this.error(`${featureName} runListener error:`, error);
        this.selfHealing.trackError(this.scopedFeature(featureName, args), { error });
        return false;
      }
    });
  }

  async onInit() {
    const logLevel = process.env.DEBUG === '1' ? LogLevel.DEBUG : LogLevel.ERROR;
    this.logger = new Logger(
      super.log.bind(this),
      super.error.bind(this),
      logLevel,
      'App',
    );
    this.logger.info('App initializing, log level:', Logger.levelToString(logLevel));

    this.selfHealing = new SelfHealingRegistry(
      (message, ...args) => this.logger.debug(message, ...args),
      this.homey,
    );

    if (process.env.DEBUG === '1') {
      await enableDebugInspector();
    }

    // Global safety net for unhandled promise rejections
    process.on('unhandledRejection', (reason, promise) => {
      this.error('⚠️ UNHANDLED PROMISE REJECTION:', reason);
      this.error('Promise:', promise);
      this.homey.notifications.createNotification({
        excerpt: 'Adlar Modbus: Internal error detected',
      }).catch(() => {});
    });

    // Global safety net for uncaught exceptions
    process.on('uncaughtException', (err) => {
      this.error('⚠️ UNCAUGHT EXCEPTION:', err);
      if (err.stack) this.error('Stack:', err.stack);
      this.homey.notifications.createNotification({
        excerpt: 'Adlar Modbus: Critical error — please restart',
      }).catch(() => {});
    });

    this.registerCopTriggerRunListeners();
    registerPowerThresholdTrigger(this.homey.flow);
    registerEnergyFlowThresholds(this.homey.flow);
    this.homey.flow.getDeviceTriggerCard('cop_trend_detected').registerRunListener(async (args, state) => (
      args.trend_type === 'any' || args.trend_type === state?.trend
    ));

    await this.setDashboardPort(DEFAULT_DASHBOARD_PORT);

    this.logger.info('App initialized');
  }

  async onUninit() {
    if (this._dashboard) {
      await this._dashboard.destroy();
      this._dashboard = null;
    }

    if (this.selfHealing) {
      this.selfHealing.destroy();
    }
    process.removeAllListeners('unhandledRejection');
    process.removeAllListeners('uncaughtException');
    this.logger.info('App uninitialized');
  }
}

module.exports = MyApp;
