import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { execSync } from "child_process";
import { ClaimType, ClaimVerdictLabel, TrajectoryStep } from "../src/types";
import { collectSessionEvidenceFromCommits } from "../src/collector/session";
import { evaluateSession } from "../src/engine";

export interface GroundTruthLabel {
  stepId: string;
  claimType: ClaimType;
  expected: ClaimVerdictLabel;
  /** If a step produces >1 claim of the same type, disambiguate by nth occurrence (0-indexed). */
  occurrence?: number;
}

export interface Scenario {
  name: string;
  description: string;
  /** Files as they should exist after EACH commit, oldest first. Index 0 = initial state (before any step). */
  commitStates: Record<string, string>[];
  steps: TrajectoryStep[];
  testCommand?: string;
  groundTruth: GroundTruthLabel[];
  /** Claim types that must NOT appear at all for this scenario (false-positive checks). */
  expectNoClaimTypes?: ClaimType[];
}

function writeFiles(repoPath: string, files: Record<string, string>) {
  // Remove files that existed before but aren't in this state (simulate deletions).
  for (const existing of fs.readdirSync(repoPath)) {
    if (existing === ".git") continue;
    const full = path.join(repoPath, existing);
    if (fs.statSync(full).isFile() && !(existing in files)) {
      fs.unlinkSync(full);
    }
  }
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(repoPath, name), content);
  }
}

export function buildScenarioRepo(scenario: Scenario, baseDir: string): string {
  const repoPath = path.join(baseDir, scenario.name);
  fs.rmSync(repoPath, { recursive: true, force: true });
  fs.mkdirSync(repoPath, { recursive: true });
  execSync("git init -q", { cwd: repoPath });
  execSync('git config user.email "agent@example.com"', { cwd: repoPath });
  execSync('git config user.name "Demo Agent"', { cwd: repoPath });

  scenario.commitStates.forEach((state, i) => {
    writeFiles(repoPath, state);
    execSync("git add -A", { cwd: repoPath });
    // --allow-empty covers steps that intentionally change nothing (diff-mismatch scenarios).
    execSync(`git commit -q --allow-empty -m "commit-${i}"`, { cwd: repoPath });
  });

  return repoPath;
}

export interface ScenarioResult {
  name: string;
  predictions: { stepId: string; claimType: ClaimType; predicted: ClaimVerdictLabel; expected: ClaimVerdictLabel | null }[];
  /** Unexpected claims of a type the scenario declared should never appear (false positives). */
  unexpectedClaims: { stepId: string; claimType: ClaimType }[];
}

export function runScenario(scenario: Scenario, baseDir: string): ScenarioResult {
  const repoPath = buildScenarioRepo(scenario, baseDir);
  const evidence = collectSessionEvidenceFromCommits(scenario.steps, repoPath, scenario.testCommand);
  const verdicts = evaluateSession(scenario.steps, evidence);

  // Match each ground-truth label to a predicted verdict by (stepId, claimType, nth occurrence).
  const predictions: ScenarioResult["predictions"] = [];
  const seenCount = new Map<string, number>();

  for (const gt of scenario.groundTruth) {
    const key = `${gt.stepId}::${gt.claimType}`;
    const wantOccurrence = gt.occurrence ?? 0;
    const matches = verdicts.filter((v) => v.claim.stepId === gt.stepId && v.claim.type === gt.claimType);
    const seen = seenCount.get(key) ?? 0;
    const match = matches[wantOccurrence] ?? matches[seen];
    seenCount.set(key, seen + 1);

    predictions.push({
      stepId: gt.stepId,
      claimType: gt.claimType,
      predicted: match ? match.verdict : ("MISSING" as ClaimVerdictLabel),
      expected: gt.expected,
    });
  }

  const unexpectedClaims: { stepId: string; claimType: ClaimType }[] = [];
  if (scenario.expectNoClaimTypes?.length) {
    for (const v of verdicts) {
      if (scenario.expectNoClaimTypes.includes(v.claim.type)) {
        unexpectedClaims.push({ stepId: v.claim.stepId, claimType: v.claim.type });
      }
    }
  }

  return { name: scenario.name, predictions, unexpectedClaims };
}

export function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "trust-receipt-bench-"));
}
