import { execFileSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function github(repository) {
  const root = "repos/" + repository + "/actions/";
  function api(path, ...flags) {
    return execFileSync("gh", ["api", root + path, ...flags], { maxBuffer: 64 * 1024 * 1024 });
  }
  function list(path, key) {
    const pages = api(path + (path.includes("?") ? "&" : "?") + "per_page=100", "--paginate", "--slurp");
    return JSON.parse(pages).flatMap(page => page[key]);
  }
  return {
    list,
    latestNight() {
      const runs = JSON.parse(api("workflows/overnight.yml/runs?branch=main&status=completed&per_page=1"));
      return runs.workflow_runs[0];
    },
    artifacts: id => list("runs/" + id + "/artifacts", "artifacts"),
    read(id, filename) {
      const dir = mkdtempSync(join(tmpdir(), "atlas-handoff-"));
      try {
        const zip = join(dir, "evidence.zip");
        const file = openSync(zip, "w");
        try {
          execFileSync("gh", ["api", root + "artifacts/" + id + "/zip"], { stdio: ["ignore", file, "inherit"] });
        } finally { closeSync(file); }
        return JSON.parse(execFileSync("unzip", ["-p", zip, filename], { maxBuffer: 16 * 1024 * 1024 }));
      } finally { rmSync(dir, { recursive: true }); }
    },
  };
}
