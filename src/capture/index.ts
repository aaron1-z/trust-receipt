import * as fs from "fs";
import { TrajectoryStep } from "../types";

/**
 * Loads a trajectory log from disk. Expected format: a JSON array of steps.
 *
 * This is intentionally format-agnostic at the boundary — if your coding agent
 * exports logs in a different shape, write a small adapter that maps its export
 * into TrajectoryStep[] and feed it here. See samples/sample-trajectory.json
 * for the canonical shape this tool expects.
 */
export function loadTrajectory(path: string): TrajectoryStep[] {
  const raw = fs.readFileSync(path, "utf-8");
  const parsed = JSON.parse(raw);

  if (!Array.isArray(parsed)) {
    throw new Error(`Expected trajectory file to contain a JSON array of steps, got: ${typeof parsed}`);
  }

  return parsed.map((s: any, i: number) => {
    if (!s.stepId || !s.statedClaim) {
      throw new Error(`Step at index ${i} is missing required fields (stepId, statedClaim).`);
    }
    return {
      stepId: s.stepId,
      timestamp: s.timestamp ?? new Date().toISOString(),
      reasoningText: s.reasoningText ?? "",
      statedClaim: s.statedClaim,
      toolCalls: s.toolCalls ?? [],
    } as TrajectoryStep;
  });
}
