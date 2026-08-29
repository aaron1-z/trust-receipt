import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { execSync } from "child_process";
import { CommandEvidence } from "../types";

/**
 * Command evidence is meant to come from an INDEPENDENT record of what actually
 * ran and what its exit code was — not the agent's own summary. Two sources are
 * supported:
 *
 * 1. A command log file (recommended): produced by whatever harness runs the
 *    agent, capturing every shell command's real stdout/stderr/exit code as it
 *    happened. This is the strongest evidence because it reflects the exact
 *    state at the time, not a re-run later.
 * 2. Re-running a specified test command against the repo's current state
 *    (fallback, used by the demo/benchmark harness where no log exists).
 */

const TEST_LIKE_PATTERN = /\b(npm test|yarn test|pnpm test|pytest|go test|cargo test|jest|mocha|vitest|rspec|phpunit)\b/i;

export interface RawCommandLogEntry {
  stepId: string;
  command: string;
  exitCode: number;
  stdout?: string;
  stderr?: string;
}

function extractFailureSignature(output: string): string | undefined {
  const lines = output.split("\n");
  const marker = lines.find((l) => /error|fail|assert|exception/i.test(l) && l.trim().length > 0);
  return marker?.trim();
}

function toCommandEvidence(entry: RawCommandLogEntry): CommandEvidence {
  const combined = `${entry.stdout ?? ""}\n${entry.stderr ?? ""}`;
  return {
    stepId: entry.stepId,
    command: entry.command,
    exitCode: entry.exitCode,
    stdoutExcerpt: (entry.stdout ?? "").slice(0, 500),
    stderrExcerpt: (entry.stderr ?? "").slice(0, 500),
    isTestLike: TEST_LIKE_PATTERN.test(entry.command),
    failureSignature: entry.exitCode !== 0 ? extractFailureSignature(combined) : undefined,
  };
}

export function loadCommandLog(path: string): Map<string, CommandEvidence[]> {
  const raw: RawCommandLogEntry[] = JSON.parse(fs.readFileSync(path, "utf-8"));
  const byStep = new Map<string, CommandEvidence[]>();
  for (const entry of raw) {
    const ev = toCommandEvidence(entry);
    const existing = byStep.get(entry.stepId) ?? [];
    existing.push(ev);
    byStep.set(entry.stepId, existing);
  }
  return byStep;
}

/** Run a command against the repo tree AS IT EXISTED AT a specific commit, not the live
 * working directory (which may be at a later commit). Uses a disposable git worktree so
 * the caller's actual working tree is never touched. This matters: without it, running a
 * test command always reflects the CURRENT state of the repo, silently giving every past
 * step credit (or blame) for code that didn't exist yet at that point in the session. */
export function runCommandAtCommit(repoPath: string, ref: string, stepId: string, command: string): CommandEvidence {
  const worktreeDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust-receipt-wt-"));
  try {
    execSync(`git worktree add --detach "${worktreeDir}" ${ref}`, { cwd: repoPath, stdio: "pipe" });
    return runCommandNow(worktreeDir, stepId, command);
  } finally {
    try {
      execSync(`git worktree remove --force "${worktreeDir}"`, { cwd: repoPath, stdio: "pipe" });
    } catch {
      fs.rmSync(worktreeDir, { recursive: true, force: true });
    }
  }
}
export function runCommandNow(repoPath: string, stepId: string, command: string): CommandEvidence {
  let stdout = "";
  let stderr = "";
  let exitCode = 0;
  try {
    stdout = execSync(command, { cwd: repoPath, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] });
  } catch (err: any) {
    stdout = err.stdout?.toString() ?? "";
    stderr = err.stderr?.toString() ?? String(err.message ?? err);
    exitCode = typeof err.status === "number" ? err.status : 1;
  }
  return toCommandEvidence({ stepId, command, exitCode, stdout, stderr });
}
