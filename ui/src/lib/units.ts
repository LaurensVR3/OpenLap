/** Speed units: telemetry speeds are km/h; people read them in theirs. */

export type SpeedUnit = 'kmh' | 'mph' | 'ms';

const FACTOR: Record<SpeedUnit, number> = { kmh: 1, mph: 0.621371, ms: 1 / 3.6 };
const LABEL: Record<SpeedUnit, string> = { kmh: 'km/h', mph: 'mph', ms: 'm/s' };

/** The unit to show: the setting, or with 'auto' the unit the file was recorded in. */
export function speedUnitFor(pref: string | undefined, sessionUnit?: string | null): SpeedUnit {
  const u = pref && pref !== 'auto' ? pref : sessionUnit || 'kmh';
  return (u in FACTOR ? u : 'kmh') as SpeedUnit;
}

export function convertSpeed(kmh: number, unit: SpeedUnit): number {
  return kmh * FACTOR[unit];
}

export function speedLabel(unit: SpeedUnit): string {
  return LABEL[unit];
}

/** "107 km/h" */
export function fmtSpeed(kmh: number | null | undefined, unit: SpeedUnit, digits = 0): string {
  if (kmh == null || !Number.isFinite(kmh)) return '—';
  return `${convertSpeed(kmh, unit).toFixed(digits)} ${LABEL[unit]}`;
}
