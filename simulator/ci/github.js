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
  function archive(id, use) {
    const dir = mkdtempSync(join(tmpdir(), "atlas-handoff-"));
    try {
      const zip = join(dir, "evidence.zip");
      const file = openSync(zip, "w");
      try {
        execFileSync("gh", ["api", root + "artifacts/" + id + "/zip"], { stdio: ["ignore", file, "inherit"] });
      } finally { closeSync(file); }
      const read = file => JSON.parse(execFileSync("unzip", ["-p", zip, file], { maxBuffer: 16 * 1024 * 1024 }));
      return use(read, zip);
    } finally { rmSync(dir, { recursive: true }); }
  }
  return {
    list,
    latestNight() {
      const runs = JSON.parse(api("workflows/overnight.yml/runs?branch=main&status=completed&per_page=1"));
      return runs.workflow_runs[0];
    },
    artifacts: id => list("runs/" + id + "/artifacts", "artifacts"),
    read: (id, filename) => archive(id, read => read(filename)),
    failedPlans(id) {
      return archive(id, (read, zip) => {
        const files = new Set(execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).split("\n"));
        const failed = [];
        for (const file of files) {
          if (!/^attempt-[\w-]+\/plan\.json$/.test(file)) continue;
          const result = file.replace("plan.json", "result.json");
          if (!files.has(result) || !read(result).passed) failed.push(read(file));
        }
        return failed;
      });
    },
  };
}
