import { execSync } from "child_process";
import { FileStateEvidence } from "../types";

function safeExec(cmd: string, cwd: string): { stdout: string; stderr: string; exitCode: number } {
  try {
    const stdout = execSync(cmd, { cwd, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 20 * 1024 * 1024 });
    return { stdout, stderr: "", exitCode: 0 };
  } catch (err: any) {
    return {
      stdout: err.stdout?.toString() ?? "",
      stderr: err.stderr?.toString() ?? String(err.message ?? err),
      exitCode: typeof err.status === "number" ? err.status : 1,
    };
  }
}

export function listCommitsOldestFirst(repoPath: string): string[] {
  const { stdout } = safeExec("git log --format=%H --reverse", repoPath);
  return stdout.trim().split("\n").filter(Boolean);
}

/** Which files existed in a given ref (relative paths), for existence checks. */
function listFilesAtRef(repoPath: string, ref: string): Set<string> {
  const { stdout } = safeExec(`git ls-tree -r --name-only ${ref}`, repoPath);
  return new Set(stdout.trim().split("\n").filter(Boolean));
}

export function diffBetweenCommits(
  repoPath: string,
  stepId: string,
  beforeRef: string,
  afterRef: string
): FileStateEvidence[] {
  const { stdout: nameOnly } = safeExec(`git diff --name-only ${beforeRef} ${afterRef}`, repoPath);
  const changedPaths = nameOnly.trim().split("\n").filter(Boolean);

  const beforeFiles = listFilesAtRef(repoPath, beforeRef);
  const afterFiles = listFilesAtRef(repoPath, afterRef);

  return changedPaths.map((path) => {
    const { stdout: diffText } = safeExec(`git diff ${beforeRef} ${afterRef} -- "${path}"`, repoPath);
    return {
      stepId,
      path,
      existedBefore: beforeFiles.has(path),
      existedAfter: afterFiles.has(path),
      contentChanged: diffText.trim().length > 0,
      diffExcerpt: diffText.slice(0, 800),
    };
  });
}
