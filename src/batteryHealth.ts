import type { BatteryHealthPoint } from "./types";

const DAY_MS = 86_400_000;

export function healthDay(day: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return NaN;
  const timestamp = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === day ? timestamp / DAY_MS : NaN;
}

export function isSameBatteryBasis(prev: BatteryHealthPoint, next: BatteryHealthPoint): boolean {
  if (prev.capacity_unit !== next.capacity_unit) return false;
  if (
    Number.isFinite(prev.design_capacity) &&
    Number.isFinite(next.design_capacity) &&
    prev.design_capacity > 0 &&
    next.design_capacity > 0
  ) {
    const maxDesign = Math.max(prev.design_capacity, next.design_capacity);
    if (Math.abs(next.design_capacity - prev.design_capacity) / maxDesign > 0.02) {
      return false;
    }
  }
  return true;
}

export function dailyHealthSeries(history: BatteryHealthPoint[], days: number | null, today: string) {
  const end = healthDay(today);
  const valid = history.filter((point) => Number.isFinite(healthDay(point.day)) && healthDay(point.day) <= end && Number.isFinite(point.health_percent) && point.health_percent > 0).sort((a, b) => a.day.localeCompare(b.day));
  const start = days === null ? Math.min(end, ...valid.map((point) => healthDay(point.day))) : end - days + 1;
  const points = valid.filter((point) => healthDay(point.day) >= start);
  const segments: BatteryHealthPoint[][] = [];
  const basisChanges: number[] = [];
  for (const point of points) {
    const segment = segments[segments.length - 1];
    const prev = segment?.[segment.length - 1];
    if (!segment || !prev) {
      segments.push([point]);
    } else {
      const sameBasis = isSameBatteryBasis(prev, point);
      if (!sameBasis) {
        basisChanges.push((healthDay(prev.day) + healthDay(point.day)) / 2);
      }
      if (!sameBasis || healthDay(point.day) - healthDay(prev.day) !== 1) {
        segments.push([point]);
      } else {
        segment.push(point);
      }
    }
  }
  const minimum = points.length ? Math.min(...points.map((point) => point.health_percent)) : 0;
  const maximum = points.length ? Math.max(...points.map((point) => point.health_percent)) : 100;
  return {
    points,
    segments,
    basisChanges,
    start: start === end ? start - 0.5 : start,
    end: start === end ? end + 0.5 : end,
    minimum: Math.max(0, Math.floor(minimum / 5) * 5 - 5),
    maximum: Math.max(100, Math.ceil(maximum / 5) * 5),
  };
}
