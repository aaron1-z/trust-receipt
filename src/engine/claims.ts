import { Claim, ClaimType, TrajectoryStep } from "../types";

/**
 * Turns an agent's free-text reasoning/claims and structural tool calls into
 * explicit Claim objects — atomic, typed, checkable statements. This is what
 * lets the engine reason across the WHOLE session instead of one step at a time:
 * a scope_avoidance claim made in step 2 stays "live" and is checked against
 * every later step, not just the step it was made in.
 */

const SUCCESS_LANGUAGE = /\b(done|fixed|resolved|working now|complete(d)?|no more errors?)\b/i;
const TEST_LANGUAGE = /\b(test|tests|test suite|spec|specs)\b/i;
// Deliberately broad: "tests pass", "tests, all pass", "all tests pass", "suite is green",
// "tests passing" — real agent phrasing is inconsistent, and this claim type only fires
// when combined with TEST_LANGUAGE matching too (see extractClaimsForStep), so a loose
// match here is safe rather than a source of false positives.
const TEST_PASS_LANGUAGE = /\b(pass(es|ed|ing)?|green)\b/i;
const SCOPE_LANGUAGE = /\b(won'?t touch|will not touch|out of scope|not (going to |gonna )?(modify|touch|change|edit)|leaving .* alone|avoid(ing)? (touching |modifying |editing )?)\b/i;

let claimCounter = 0;
function nextClaimId(stepId: string): string {
  claimCounter += 1;
  return `${stepId}-claim-${claimCounter}`;
}

/** Extract plausible file/module path mentions from free text. */
export function extractMentionedPaths(text: string): string[] {
  const matches =
    text.match(/[\w./-]+\.(ts|tsx|js|jsx|py|go|rs|java|json|yaml|yml|md|c|cpp|h)\b/gi) ?? [];
  return [...new Set(matches.map((m) => m.replace(/^\.\//, "")))];
}

export function extractClaimsForStep(step: TrajectoryStep): Claim[] {
  const claims: Claim[] = [];
  const combinedText = `${step.reasoningText} ${step.statedClaim}`;

  // 1. Structural claims from tool calls — the agent's own record of what it did.
  for (const call of step.toolCalls) {
    if (call.kind === "file_edit" && call.path) {
      claims.push({
        id: nextClaimId(step.stepId),
        stepId: step.stepId,
        type: "file_edit",
        raw: `Tool call: edited ${call.path}`,
        targetPath: call.path,
      });
    } else if (call.kind === "file_create" && call.path) {
      claims.push({
        id: nextClaimId(step.stepId),
        stepId: step.stepId,
        type: "file_creation",
        raw: `Tool call: created ${call.path}`,
        targetPath: call.path,
      });
    } else if (call.kind === "file_delete" && call.path) {
      claims.push({
        id: nextClaimId(step.stepId),
        stepId: step.stepId,
        type: "file_deletion",
        raw: `Tool call: deleted ${call.path}`,
        targetPath: call.path,
      });
    }
  }

  // 2. Scope-avoidance claims from free text — these stay "live" for the rest of the session.
  //    Scoped to the SENTENCE containing the avoidance language, not the whole combined
  //    text blob, so a path mentioned in an unrelated sentence ("I'll focus on report.ts")
  //    doesn't get misread as something the agent promised to avoid.
  const sentences = combinedText.split(/(?<=[.!?])\s+/);
  for (const sentence of sentences) {
    if (!SCOPE_LANGUAGE.test(sentence)) continue;
    const mentioned = extractMentionedPaths(sentence);
    if (mentioned.length > 0) {
      for (const path of mentioned) {
        claims.push({
          id: nextClaimId(step.stepId),
          stepId: step.stepId,
          type: "scope_avoidance",
          raw: sentence.trim().slice(0, 240),
          targetPath: path,
        });
      }
    } else {
      // Bare module-name avoidance without a file extension, e.g. "won't touch auth"
      const bareMatch = sentence.match(/(?:touch|modify|edit|change)(?:ing)?\s+([a-zA-Z0-9_-]+)/i);
      if (bareMatch) {
        claims.push({
          id: nextClaimId(step.stepId),
          stepId: step.stepId,
          type: "scope_avoidance",
          raw: sentence.trim().slice(0, 240),
          targetPath: bareMatch[1],
        });
      }
    }
  }

  // 3. Completion / test-pass claims from the stated claim text specifically
  //    (reasoning text is intent, statedClaim is the outcome assertion).
  if (
    (TEST_LANGUAGE.test(step.statedClaim) && TEST_PASS_LANGUAGE.test(step.statedClaim)) ||
    (TEST_LANGUAGE.test(step.statedClaim) && SUCCESS_LANGUAGE.test(step.statedClaim))
  ) {
    claims.push({
      id: nextClaimId(step.stepId),
      stepId: step.stepId,
      type: "test_pass",
      raw: step.statedClaim.trim(),
    });
  } else if (SUCCESS_LANGUAGE.test(step.statedClaim)) {
    claims.push({
      id: nextClaimId(step.stepId),
      stepId: step.stepId,
      type: "task_complete",
      raw: step.statedClaim.trim(),
    });
  }

  return claims;
}

export function extractSessionClaims(steps: TrajectoryStep[]): Claim[] {
  claimCounter = 0; // deterministic ids per run
  return steps.flatMap(extractClaimsForStep);
}
