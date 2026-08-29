import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { FileStateEvidence } from "../types";

/**
 * Snapshot-based evidence collection for sessions that don't map cleanly onto
 * one git commit per step (e.g. the agent commits in batches, or not at all).
 * The caller records a snapshot of the working tree before/after each step
 * (via `trust-receipt snapshot`), and this module diffs consecutive snapshots.
 */

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "build", ".trust-receipt"]);

function walk(dir: string, base: string, out: Record<string, string>) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full);
    if (entry.isDirectory()) {
      walk(full, base, out);
    } else if (entry.isFile()) {
      const content = fs.readFileSync(full);
      out[rel] = crypto.createHash("sha256").update(content).digest("hex");
    }
  }
}

export interface Manifest {
  label: string;
  takenAt: string;
  files: Record<string, string>; // relative path -> sha256
}

/** Take a full snapshot manifest of a repo's working tree (hashes only, not content copies). */
export function takeManifest(repoPath: string, label: string): Manifest {
  const files: Record<string, string> = {};
  walk(repoPath, repoPath, files);
  return { label, takenAt: new Date().toISOString(), files };
}

export function saveManifest(manifest: Manifest, storeDir: string): string {
  fs.mkdirSync(storeDir, { recursive: true });
  const outPath = path.join(storeDir, `${manifest.label}.json`);
  fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2));
  return outPath;
}

export function loadManifest(storeDir: string, label: string): Manifest {
  const p = path.join(storeDir, `${label}.json`);
  if (!fs.existsSync(p)) {
    throw new Error(`No snapshot found for label "${label}" in ${storeDir}. Did you run 'snapshot' before this step?`);
  }
  return JSON.parse(fs.readFileSync(p, "utf-8"));
}

/**
 * Diff two manifests into FileStateEvidence. Since manifests only store hashes
 * (not content), diffExcerpt notes what changed rather than showing a unified
 * diff — good enough to prove "this file changed" without needing full copies.
 */
export function diffManifests(stepId: string, before: Manifest, after: Manifest): FileStateEvidence[] {
  const allPaths = new Set([...Object.keys(before.files), ...Object.keys(after.files)]);
  const results: FileStateEvidence[] = [];

  for (const path of allPaths) {
    const beforeHash = before.files[path];
    const afterHash = after.files[path];
    const existedBefore = beforeHash !== undefined;
    const existedAfter = afterHash !== undefined;
    const contentChanged = beforeHash !== afterHash;

    if (!contentChanged) continue; // unchanged files aren't evidence of anything

    let note: string;
    if (!existedBefore && existedAfter) note = `file created (sha256:${afterHash.slice(0, 12)}...)`;
    else if (existedBefore && !existedAfter) note = `file deleted (was sha256:${beforeHash!.slice(0, 12)}...)`;
    else note = `content changed (sha256 ${beforeHash!.slice(0, 8)}... -> ${afterHash!.slice(0, 8)}...)`;

    results.push({ stepId, path, existedBefore, existedAfter, contentChanged, diffExcerpt: note });
  }

  return results;
}
