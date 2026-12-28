import type { Report } from "./index.js";

function kind(report: Report) {
  if ("queue" in report) return "queue";
  if ("update" in report) return report.update.taskId;
  const { measurement } = report;
  return measurement.report === "setting" ? measurement.setting : measurement.report;
}

function time(report: Report) {
  if ("queue" in report) return report.queue.effectiveAt;
  if ("update" in report) return report.update.eventTime;
  return report.measurement.measuredAt;
}

export function replay<T extends Report>(reports: Iterable<T>) {
  const latest = new Map<string, T>();
  const gaps: T[] = [];
  for (const report of reports) {
    const key = kind(report);
    const previous = latest.get(key);
    if (previous && time(previous) > time(report)) gaps.push(report);
    else {
      if (previous) gaps.push(previous);
      latest.set(key, report);
    }
  }
  return [...latest.values(), ...gaps];
}
