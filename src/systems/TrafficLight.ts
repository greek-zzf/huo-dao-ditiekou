import type { TrafficLightPhase, TuningConfig } from '../types';

export class TrafficLight {
  public phase: TrafficLightPhase;
  public phaseElapsedSec: number;
  public cycleIndex = 0;

  private readonly durations: Record<TrafficLightPhase, number>;

  constructor(config: TuningConfig['trafficLight']) {
    this.durations = {
      pedestrian_green: config.pedestrianGreenSec,
      warning: config.warningSec,
      pedestrian_red: config.pedestrianRedSec,
    };
    this.phase = config.initialPhase;
    this.phaseElapsedSec = Math.min(config.initialElapsedSec, this.durations[this.phase] - 0.05);
  }

  public update(dtSec: number): void {
    this.phaseElapsedSec += dtSec;
    const duration = this.durations[this.phase];
    if (this.phaseElapsedSec >= duration) {
      this.phaseElapsedSec -= duration;
      this.advancePhase();
    }
  }

  private advancePhase(): void {
    if (this.phase === 'pedestrian_red') {
      this.phase = 'pedestrian_green';
    } else if (this.phase === 'pedestrian_green') {
      this.phase = 'warning';
    } else {
      this.phase = 'pedestrian_red';
      this.cycleIndex += 1;
    }
  }

  public get remainingSec(): number {
    return Math.max(0, this.durations[this.phase] - this.phaseElapsedSec);
  }

  public isVehicleRed(): boolean {
    return this.phase === 'pedestrian_green' || this.phase === 'warning';
  }

  public shouldQueueRedLight(queueAheadSec: number): boolean {
    return this.phase === 'pedestrian_red' && this.remainingSec <= queueAheadSec;
  }

  /**
   * Returns seconds left until pedestrian green ends (includes warning phase).
   * Returns null when pedestrian light is currently red.
   */
  public getRemainingPedestrianGreenSec(): number | null {
    if (this.phase === 'warning') {
      return this.remainingSec;
    }
    if (this.phase === 'pedestrian_green') {
      return this.remainingSec + this.durations.warning;
    }
    return null;
  }
}
