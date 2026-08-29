import * as crypto from "crypto";
import { CommandEvidence, FileStateEvidence, SessionEvidence, StepEvidence, TrajectoryStep } from "../types";
import { diffBetweenCommits, listCommitsOldestFirst } from "./git-source";
import { diffManifests, loadManifest, Manifest } from "./snapshot-source";
import { runCommandAtCommit } from "./commands";

function hashStepEvidence(files: FileStateEvidence[], commands: CommandEvidence[]): string {
  return crypto.createHash("sha256").update(JSON.stringify({ files, commands })).digest("hex");
}

function buildFileTouchTimeline(byStep: Map<string, StepEvidence>, orderedStepIds: string[]): Map<string, string[]> {
  const timeline = new Map<string, string[]>();
  for (const stepId of orderedStepIds) {
    const ev = byStep.get(stepId);
    if (!ev) continue;
    for (const f of ev.files) {
      if (!f.contentChanged) continue;
      const list = timeline.get(f.path) ?? [];
      list.push(stepId);
      timeline.set(f.path, list);
    }
  }
  return timeline;
}

/**
 * Collect evidence for a whole session where the repo has one commit per step
 * (commits oldest-first, one more commit than there are steps: the initial state
 * plus one commit after each step).
 */
export function collectSessionEvidenceFromCommits(
  steps: TrajectoryStep[],
  repoPath: string,
  testCommand?: string
): SessionEvidence {
  const commits = listCommitsOldestFirst(repoPath);
  if (commits.length < steps.length + 1) {
    console.warn(
      `Warning: repo has ${commits.length} commits but ${steps.length} steps expect ${steps.length + 1} ` +
      `(one initial + one per step). Steps beyond available commits will have no file evidence.`
    );
  }

  const byStep = new Map<string, StepEvidence>();
  steps.forEach((step, i) => {
    const beforeRef = commits[i];
    const afterRef = commits[i + 1];
    const files = beforeRef && afterRef ? diffBetweenCommits(repoPath, step.stepId, beforeRef, afterRef) : [];
    const commands: CommandEvidence[] = [];
    if (testCommand && afterRef) {
      // Run against the tree AS IT EXISTED at this step's commit (via a disposable
      // worktree), not the live working directory — see runCommandAtCommit for why
      // this matters: without it every step's test evidence reflects wherever the
      // repo currently sits (usually the final commit), not that step's actual state.
      commands.push(runCommandAtCommit(repoPath, afterRef, step.stepId, testCommand));
    }
    byStep.set(step.stepId, {
      stepId: step.stepId,
      files,
      commands,
      evidenceHash: hashStepEvidence(files, commands),
    });
  });

  const fileTouchTimeline = buildFileTouchTimeline(byStep, steps.map((s) => s.stepId));
  return { byStep, fileTouchTimeline };
}

/**
 * Collect evidence for a session using pre-recorded snapshots (no commit-per-step
 * assumption). Expects a manifest per step boundary: "initial", step-1's label, etc.
 * The caller must have already run `trust-receipt snapshot` before/after each step.
 */
export function collectSessionEvidenceFromSnapshots(
  steps: TrajectoryStep[],
  snapshotDir: string,
  commandLogByStep?: Map<string, CommandEvidence[]>
): SessionEvidence {
  const byStep = new Map<string, StepEvidence>();
  let prevManifest: Manifest = loadManifest(snapshotDir, "initial");

  for (const step of steps) {
    let afterManifest: Manifest;
    try {
      afterManifest = loadManifest(snapshotDir, step.stepId);
    } catch {
      // No snapshot recorded for this step — leave it with no file evidence (will be "unverified").
      byStep.set(step.stepId, {
        stepId: step.stepId,
        files: [],
        commands: commandLogByStep?.get(step.stepId) ?? [],
        evidenceHash: hashStepEvidence([], commandLogByStep?.get(step.stepId) ?? []),
      });
      continue;
    }
    const files = diffManifests(step.stepId, prevManifest, afterManifest);
    const commands = commandLogByStep?.get(step.stepId) ?? [];
    byStep.set(step.stepId, {
      stepId: step.stepId,
      files,
      commands,
      evidenceHash: hashStepEvidence(files, commands),
    });
    prevManifest = afterManifest;
  }

  const fileTouchTimeline = buildFileTouchTimeline(byStep, steps.map((s) => s.stepId));
  return { byStep, fileTouchTimeline };
}
