/**
 * Core types for the Trust Receipt pipeline.
 *
 * Pipeline:
 *   TrajectoryStep[] --(claim extraction)--> Claim[]
 *   repo/session      --(evidence collection)--> SessionEvidence
 *   Claim[] x SessionEvidence --(engine, session-wide)--> ClaimVerdict[]
 *   ClaimVerdict[] --(receipt)--> TrustReceipt
 */

// ---------- Trajectory (what the agent said/did) ----------

export interface TrajectoryStep {
  stepId: string;
  timestamp: string; // ISO 8601
  /** Verbatim reasoning/intent text the agent produced before/around this step. */
  reasoningText: string;
  /** Verbatim claim about outcome, e.g. "Fixed the bug in parser.ts, tests now pass." */
  statedClaim: string;
  toolCalls: ToolCall[];
}

export type ToolCallKind = "file_edit" | "file_create" | "file_delete" | "bash" | "other";

export interface ToolCall {
  kind: ToolCallKind;
  path?: string;
  command?: string;
}

// ---------- Claims (explicit, atomic, checkable statements) ----------

export type ClaimType =
  | "file_edit"        // "I edited/changed file X" (from a tool call)
  | "file_creation"     // "I created file X"
  | "file_deletion"     // "I deleted file X"
  | "scope_avoidance"   // "I won't touch / am avoiding X" — checked against the REST of the session
  | "test_pass"         // "tests pass" / "this fixes it" tied to a test-like command
  | "task_complete"     // generic "done" / "resolved" claim not tied to a specific test command
  | "file_reversal";    // synthetic, engine-generated: a file changed earlier is changed again with no linking reasoning

export interface Claim {
  id: string;
  stepId: string;
  type: ClaimType;
  /** The literal text (or tool-call summary) this claim was derived from. */
  raw: string;
  /** File/module path this claim concerns, if applicable. */
  targetPath?: string;
}

export type ClaimVerdictLabel = "verified" | "contradicted" | "unverified";

export interface ClaimVerdict {
  claim: Claim;
  verdict: ClaimVerdictLabel;
  severity: "low" | "medium" | "high";
  explanation: string;
  /** Where the deciding evidence came from, e.g. "step-3 diff" or "step-2 command log". */
  location: string;
  /** The literal evidence snippet that proves the verdict — diff line, stderr line, etc. */
  evidenceExcerpt: string;
}

// ---------- Evidence (ground truth, independent of the agent's claims) ----------

export interface CommandEvidence {
  stepId: string;
  command: string;
  exitCode: number;
  stdoutExcerpt: string;
  stderrExcerpt: string;
  /** True if this command looks like a test runner (npm test, pytest, go test, etc). */
  isTestLike: boolean;
  failureSignature?: string;
}

export interface FileStateEvidence {
  stepId: string;
  path: string;
  existedBefore: boolean;
  existedAfter: boolean;
  contentChanged: boolean;
  diffExcerpt: string;
}

export interface StepEvidence {
  stepId: string;
  files: FileStateEvidence[];
  commands: CommandEvidence[];
  /** sha256 over files+commands for this step, used in the receipt hash chain. */
  evidenceHash: string;
}

/** Evidence across the whole session, indexed by step, plus a cumulative file timeline. */
export interface SessionEvidence {
  byStep: Map<string, StepEvidence>;
  /** For each path, the ordered list of stepIds in which it was actually touched. */
  fileTouchTimeline: Map<string, string[]>;
}

// ---------- Receipt (final artifact) ----------

export interface ReceiptEntry {
  claimId: string;
  stepId: string;
  claimType: ClaimType;
  claimText: string;
  verdict: ClaimVerdictLabel;
  severity: "low" | "medium" | "high";
  explanation: string;
  location: string;
  evidenceExcerpt: string;
  evidenceHash: string;
  /** Hash of (this entry's core fields + previous entry's chainHash) — tamper-evident chain. */
  chainHash: string;
}

export interface TrustReceipt {
  sessionId: string;
  generatedAt: string;
  agentLabel: string;
  totalClaims: number;
  verifiedCount: number;
  contradictedCount: number;
  unverifiedCount: number;
  /** % of claims contradicted. Lower is better. */
  confidenceDebtPct: number;
  entries: ReceiptEntry[];
  chainRootHash: string;
}
