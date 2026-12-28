import type { Report } from "./index.js";

function kind(report: Report) {
  if ("queue" in report) return "queue";
  if ("update" in report) return report.update.taskId;
  if ("upload" in report) return "file";
  const { measurement } = report;
  if (measurement.report === "observation") return "thread-" + measurement.thread;
  return measurement.report === "setting" ? measurement.setting : measurement.report;
}

function time(report: Report) {
  if ("queue" in report) return report.queue.effectiveAt;
  if ("update" in report) return report.update.eventTime;
  if ("upload" in report) return "";
  if (report.measurement.report === "observation") return report.measurement.observedAt;
  return report.measurement.measuredAt;
}

export function replay<T extends Report>(reports: Iterable<T>) {
  // For equal event times Core keeps the last arrival. Keep ties in source order.
  const latest = new Map<string, T[]>();
  const gaps: T[] = [];
  for (const report of reports) {
    const key = kind(report);
    const group = latest.get(key);
    if (!group) latest.set(key, [report]);
    else if (time(group[0]) === time(report)) group.push(report);
    else if (time(group[0]) > time(report)) gaps.push(report);
    else {
      gaps.push(...group);
      latest.set(key, [report]);
    }
  }
  return [...latest.values()].flat().concat(gaps);
}
