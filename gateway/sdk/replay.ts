import type { Report } from "./index.js";

// A malformed measurement still travels to the Gateway for a receipt and a diagnostic.
export function observedThread(report: Report | { measurement: null }) {
  if ("measurement" in report && report.measurement?.report === "observation") return report.measurement.thread;
  return 0;
}

function stamp(report: Report): [key: string, time: string] {
  if ("queue" in report) return ["queue", report.queue.effectiveAt];
  if ("update" in report) return [report.update.taskId, report.update.eventTime];
  if ("upload" in report) return ["file", ""];
  const { measurement } = report;
  if (measurement.report === "observation") return ["thread-" + measurement.thread, measurement.observedAt];
  return [measurement.report === "setting" ? measurement.setting : measurement.report, measurement.measuredAt];
}

export function replay<T extends Report>(reports: Iterable<T>) {
  // For equal event times Core keeps the last arrival. Keep ties in source order.
  const latest = new Map<string, { time: string; reports: T[] }>();
  const gaps: T[] = [];
  for (const report of reports) {
    const [key, time] = stamp(report);
    const group = latest.get(key);
    if (!group || group.time < time) {
      if (group) gaps.push(...group.reports);
      latest.set(key, { time, reports: [report] });
    } else if (group.time === time) group.reports.push(report);
    else gaps.push(report);
  }
  return [...latest.values()].flatMap(group => group.reports).concat(gaps);
}
