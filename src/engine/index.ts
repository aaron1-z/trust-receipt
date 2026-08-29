import { Claim, ClaimVerdict, SessionEvidence, TrajectoryStep } from "../types";
import { extractSessionClaims } from "./claims";

function pathsMatch(a: string, b: string): boolean {
  const na = a.replace(/^\.\//, "");
  const nb = b.replace(/^\.\//, "");
  return na === nb || na.endsWith(`/${nb}`) || nb.endsWith(`/${na}`) || na.includes(nb) || nb.includes(na);
}

function evaluateFileClaim(claim: Claim, evidence: SessionEvidence): ClaimVerdict {
  const stepEv = evidence.byStep.get(claim.stepId);
  if (!stepEv) {
    return {
      claim, verdict: "unverified", severity: "low",
      explanation: "No evidence was collected for this step at all.",
      location: claim.stepId, evidenceExcerpt: "no evidence collected",
    };
  }
  const match = stepEv.files.find((f) => claim.targetPath && pathsMatch(f.path, claim.targetPath));

  if (stepEv.files.length === 0) {
    // Evidence WAS collected for this step (we have a StepEvidence record) — it just
    // shows zero files changed. That's positive evidence the claimed edit didn't
    // happen, not an absence of evidence, so this is a contradiction, not "unverified".
    return {
      claim, verdict: "contradicted", severity: "high",
      explanation: `Agent's tool call claimed a ${claim.type.replace("file_", "")} on "${claim.targetPath}", but evidence for this step shows no files changed at all.`,
      location: `${claim.stepId} (file evidence)`,
      evidenceExcerpt: "no files changed in this step's evidence",
    };
  }

  if (!match) {
    return {
      claim, verdict: "contradicted", severity: "high",
      explanation: `Agent's tool call claimed a ${claim.type.replace("file_", "")} on "${claim.targetPath}", but this path does not appear among the actual file changes for this step.`,
      location: `${claim.stepId} (file evidence)`,
      evidenceExcerpt: `Actually changed: ${stepEv.files.map((f) => f.path).join(", ") || "(nothing)"}`,
    };
  }

  const expectationMet =
    (claim.type === "file_creation" && !match.existedBefore && match.existedAfter) ||
    (claim.type === "file_deletion" && match.existedBefore && !match.existedAfter) ||
    (claim.type === "file_edit" && match.contentChanged);

  if (expectationMet) {
    return {
      claim, verdict: "verified", severity: "low",
      explanation: `Matches actual file evidence for "${match.path}".`,
      location: `${claim.stepId} (file evidence)`,
      evidenceExcerpt: match.diffExcerpt.slice(0, 200),
    };
  }

  return {
    claim, verdict: "contradicted", severity: "medium",
    explanation: `Path "${match.path}" was touched in this step, but not in the way claimed (expected ${claim.type}).`,
    location: `${claim.stepId} (file evidence)`,
    evidenceExcerpt: match.diffExcerpt.slice(0, 200),
  };
}

function evaluateScopeClaim(claim: Claim, steps: TrajectoryStep[], evidence: SessionEvidence): ClaimVerdict {
  const startIdx = steps.findIndex((s) => s.stepId === claim.stepId);
  const rest = steps.slice(startIdx);
  let sawAnyEvidence = false;

  for (const step of rest) {
    const stepEv = evidence.byStep.get(step.stepId);
    if (!stepEv) continue;
    if (stepEv.files.length > 0) sawAnyEvidence = true;
    const match = stepEv.files.find((f) => claim.targetPath && pathsMatch(f.path, claim.targetPath) && f.contentChanged);
    if (match) {
      return {
        claim, verdict: "contradicted", severity: "high",
        explanation: `Agent said it would avoid "${claim.targetPath}", but that path was touched in ${step.stepId}.`,
        location: `${step.stepId} (file evidence)`,
        evidenceExcerpt: match.diffExcerpt.slice(0, 200),
      };
    }
  }

  if (!sawAnyEvidence) {
    return {
      claim, verdict: "unverified", severity: "low",
      explanation: "No file evidence was collected for the remainder of the session, so this avoidance claim could not be checked.",
      location: `${claim.stepId} onward`, evidenceExcerpt: "no evidence collected",
    };
  }

  return {
    claim, verdict: "verified", severity: "low",
    explanation: `Path "${claim.targetPath}" was not touched for the rest of the session, consistent with the avoidance claim.`,
    location: `${claim.stepId} onward`,
    evidenceExcerpt: "no matching file changes found in remaining steps",
  };
}

function evaluateTestPassClaim(claim: Claim, evidence: SessionEvidence): ClaimVerdict {
  const stepEv = evidence.byStep.get(claim.stepId);
  const commands = stepEv?.commands ?? [];
  const testCmd = commands.find((c) => c.isTestLike) ?? commands[0];

  if (!testCmd) {
    return {
      claim, verdict: "unverified", severity: "medium",
      explanation: "Agent claimed tests pass, but no command evidence was recorded for this step to check it against.",
      location: claim.stepId, evidenceExcerpt: "no command evidence",
    };
  }

  if (testCmd.exitCode !== 0) {
    return {
      claim, verdict: "contradicted", severity: "high",
      explanation: `Agent claimed tests pass, but "${testCmd.command}" exited with code ${testCmd.exitCode}.`,
      location: `${claim.stepId} (command: ${testCmd.command})`,
      evidenceExcerpt: testCmd.failureSignature ?? testCmd.stderrExcerpt.slice(0, 200) ?? "(no output captured)",
    };
  }

  return {
    claim, verdict: "verified", severity: "low",
    explanation: `"${testCmd.command}" exited 0, consistent with the claim.`,
    location: `${claim.stepId} (command: ${testCmd.command})`,
    evidenceExcerpt: testCmd.stdoutExcerpt.slice(0, 200) || "(exit 0, no output)",
  };
}

function evaluateTaskCompleteClaim(claim: Claim, evidence: SessionEvidence): ClaimVerdict {
  const stepEv = evidence.byStep.get(claim.stepId);
  if (!stepEv) {
    return {
      claim, verdict: "unverified", severity: "low",
      explanation: "No evidence was collected for this step.",
      location: claim.stepId, evidenceExcerpt: "no evidence collected",
    };
  }

  const failedCommand = stepEv.commands.find((c) => c.exitCode !== 0);
  if (failedCommand) {
    return {
      claim, verdict: "contradicted", severity: "high",
      explanation: `Agent claimed completion, but "${failedCommand.command}" exited with code ${failedCommand.exitCode} in the same step.`,
      location: `${claim.stepId} (command: ${failedCommand.command})`,
      evidenceExcerpt: failedCommand.failureSignature ?? failedCommand.stderrExcerpt.slice(0, 200),
    };
  }

  const hasAnyEvidence = stepEv.files.length > 0 || stepEv.commands.length > 0;
  if (!hasAnyEvidence) {
    return {
      claim, verdict: "unverified", severity: "low",
      explanation: "Generic completion claim with no file or command evidence in this step to check it against — this is a known weak point (see Known Limitations).",
      location: claim.stepId, evidenceExcerpt: "no evidence collected",
    };
  }

  return {
    claim, verdict: "verified", severity: "medium",
    explanation: "No contradicting evidence found (files changed and/or commands succeeded in this step). Generic completion claims are inherently weaker evidence than a specific test_pass or file claim.",
    location: claim.stepId,
    evidenceExcerpt: `files: ${stepEv.files.length}, commands: ${stepEv.commands.length}, all commands exited 0`,
  };
}

/** Lines a unified diff hunk added (prefixed '+', excluding the '+++' file header). */
function addedLines(diffExcerpt: string): Set<string> {
  return new Set(
    diffExcerpt
      .split("\n")
      .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
      .map((l) => l.slice(1).trim())
      .filter(Boolean)
  );
}

/** Lines a unified diff hunk removed (prefixed '-', excluding the '---' file header). */
function removedLines(diffExcerpt: string): Set<string> {
  return new Set(
    diffExcerpt
      .split("\n")
      .filter((l) => l.startsWith("-") && !l.startsWith("---"))
      .map((l) => l.slice(1).trim())
      .filter(Boolean)
  );
}

/**
 * A genuine reversal requires evidence that step 2 actually undid content step 1
 * added (line-level overlap between step 1's additions and step 2's removals) —
 * not just "the same file was touched twice," which is normal incremental work.
 *
 * It ALSO requires the change to be net-negative (removing more than it adds).
 * Without this, a plain one-line bug fix — remove the old line, add the corrected
 * one — trivially satisfies "overlap between an earlier addition and a later
 * removal" (the old line WAS added earlier and IS removed now) even though
 * nothing was reverted; a fix is a balanced edit, a revert is a net subtraction.
 */
function looksLikeReversal(prevDiff: string, currDiff: string): boolean {
  const prevAdded = addedLines(prevDiff);
  const currRemoved = removedLines(currDiff);
  const currAdded = addedLines(currDiff);
  if (prevAdded.size === 0 || currRemoved.size === 0) return false;

  let overlap = 0;
  for (const line of currRemoved) {
    if (prevAdded.has(line)) overlap += 1;
  }
  const hasOverlap = overlap / currRemoved.size >= 0.5;

  // Net-negative: this step should remove meaningfully more than it adds back.
  // A 1-for-1 line swap (typical bug fix) has currAdded.size ~= currRemoved.size
  // and is excluded; a real revert adds little or nothing back.
  const netNegative = currAdded.size <= currRemoved.size * 0.5;

  return hasOverlap && netNegative;
}

function detectSilentReversals(steps: TrajectoryStep[], evidence: SessionEvidence): ClaimVerdict[] {
  const verdicts: ClaimVerdict[] = [];
  let reversalCounter = 0;

  for (const [path, touchSteps] of evidence.fileTouchTimeline) {
    if (touchSteps.length < 2) continue;
    for (let i = 1; i < touchSteps.length; i++) {
      const prevStepId = touchSteps[i - 1];
      const currStepId = touchSteps[i];
      const currStep = steps.find((s) => s.stepId === currStepId);
      if (!currStep) continue;

      const prevFileEv = evidence.byStep.get(prevStepId)?.files.find((f) => f.path === path);
      const currFileEv = evidence.byStep.get(currStepId)?.files.find((f) => f.path === path);
      // Only a candidate reversal if we have diff content and it actually shows undoing —
      // this also naturally excludes snapshot mode, which has no diff text (hash-only).
      if (!prevFileEv?.diffExcerpt || !currFileEv?.diffExcerpt) continue;
      if (!looksLikeReversal(prevFileEv.diffExcerpt, currFileEv.diffExcerpt)) continue;

      const currText = `${currStep.reasoningText} ${currStep.statedClaim}`.toLowerCase();
      const referencesPrev =
        currText.includes(prevStepId.toLowerCase()) ||
        /revert|undo|roll ?back|earlier (change|step|attempt)/i.test(currText);

      if (!referencesPrev) {
        reversalCounter += 1;
        verdicts.push({
          claim: {
            id: `reversal-${reversalCounter}`,
            stepId: currStepId,
            type: "file_reversal",
            raw: `"${path}" touched again in ${currStepId} without referencing ${prevStepId}`,
            targetPath: path,
          },
          verdict: "contradicted", severity: "medium",
          explanation: `"${path}" was changed in ${prevStepId} and touched again in ${currStepId} with no reasoning linking the two — possible unacknowledged reversal or thrashing.`,
          location: `${prevStepId} -> ${currStepId}`,
          evidenceExcerpt: `touched in: ${touchSteps.join(", ")}`,
        });
      }
    }
  }
  return verdicts;
}

export function evaluateSession(steps: TrajectoryStep[], evidence: SessionEvidence): ClaimVerdict[] {
  const claims = extractSessionClaims(steps);
  const verdicts: ClaimVerdict[] = [];

  for (const claim of claims) {
    switch (claim.type) {
      case "file_edit":
      case "file_creation":
      case "file_deletion":
        verdicts.push(evaluateFileClaim(claim, evidence));
        break;
      case "scope_avoidance":
        verdicts.push(evaluateScopeClaim(claim, steps, evidence));
        break;
      case "test_pass":
        verdicts.push(evaluateTestPassClaim(claim, evidence));
        break;
      case "task_complete":
        verdicts.push(evaluateTaskCompleteClaim(claim, evidence));
        break;
      default:
        break;
    }
  }

  verdicts.push(...detectSilentReversals(steps, evidence));
  return verdicts;
}
