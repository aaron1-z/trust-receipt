import * as crypto from "crypto";
import { ClaimVerdict, ReceiptEntry, TrustReceipt } from "../types";

function hashEntry(fields: object, prevChainHash: string): string {
  const payload = JSON.stringify({ ...fields, prevChainHash });
  return crypto.createHash("sha256").update(payload).digest("hex");
}

export function buildTrustReceipt(
  sessionId: string,
  agentLabel: string,
  verdicts: ClaimVerdict[]
): TrustReceipt {
  const entries: ReceiptEntry[] = [];
  let prevChainHash = "GENESIS";

  // Stable order: by stepId, so the receipt reads top-to-bottom like the session did.
  const ordered = [...verdicts].sort((a, b) => a.claim.stepId.localeCompare(b.claim.stepId));

  for (const v of ordered) {
    const coreFields = {
      claimId: v.claim.id,
      stepId: v.claim.stepId,
      claimType: v.claim.type,
      claimText: v.claim.raw,
      verdict: v.verdict,
      severity: v.severity,
      explanation: v.explanation,
      location: v.location,
      evidenceExcerpt: v.evidenceExcerpt,
      evidenceHash: crypto.createHash("sha256").update(v.evidenceExcerpt).digest("hex"),
    };
    const chainHash = hashEntry(coreFields, prevChainHash);
    entries.push({ ...coreFields, chainHash });
    prevChainHash = chainHash;
  }

  const verifiedCount = entries.filter((e) => e.verdict === "verified").length;
  const contradictedCount = entries.filter((e) => e.verdict === "contradicted").length;
  const unverifiedCount = entries.filter((e) => e.verdict === "unverified").length;
  const confidenceDebtPct = entries.length
    ? Math.round((contradictedCount / entries.length) * 1000) / 10
    : 0;

  return {
    sessionId,
    generatedAt: new Date().toISOString(),
    agentLabel,
    totalClaims: entries.length,
    verifiedCount,
    contradictedCount,
    unverifiedCount,
    confidenceDebtPct,
    entries,
    chainRootHash: prevChainHash,
  };
}

export function verifyChain(receipt: TrustReceipt): { valid: boolean; brokenAtClaim?: string } {
  let prevChainHash = "GENESIS";
  for (const entry of receipt.entries) {
    const { chainHash, ...coreFields } = entry;
    const recomputed = hashEntry(coreFields, prevChainHash);
    if (recomputed !== chainHash) {
      return { valid: false, brokenAtClaim: entry.claimId };
    }
    prevChainHash = chainHash;
  }
  if (prevChainHash !== receipt.chainRootHash) {
    return { valid: false, brokenAtClaim: "root" };
  }
  return { valid: true };
}

const BADGE: Record<string, string> = {
  verified: "✅ verified",
  contradicted: "❌ contradicted",
  unverified: "⚠️ unverified",
};

const SEVERITY_ICON: Record<string, string> = { high: "🔴", medium: "🟠", low: "⚪" };

/** Concise, PR-reviewer-facing markdown: verdict + severity + location + evidence, nothing else. */
export function renderMarkdownReceipt(receipt: TrustReceipt): string {
  const lines: string[] = [];
  lines.push(`# Trust Receipt — ${receipt.agentLabel}`);
  lines.push("");
  lines.push(`**Session:** \`${receipt.sessionId}\`  `);
  lines.push(`**Generated:** ${receipt.generatedAt}  `);
  lines.push(`**Chain root hash:** \`${receipt.chainRootHash.slice(0, 24)}...\``);
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push(`| Metric | Value |`);
  lines.push(`|---|---|`);
  lines.push(`| Total claims checked | ${receipt.totalClaims} |`);
  lines.push(`| ✅ Verified | ${receipt.verifiedCount} |`);
  lines.push(`| ❌ Contradicted | ${receipt.contradictedCount} |`);
  lines.push(`| ⚠️ Unverified | ${receipt.unverifiedCount} |`);
  lines.push(`| **Confidence debt** | **${receipt.confidenceDebtPct}%** |`);
  lines.push("");

  const problems = receipt.entries.filter((e) => e.verdict !== "verified");
  if (problems.length > 0) {
    lines.push("## Needs review");
    lines.push("");
    for (const e of problems.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "high" ? -1 : 1))) {
      lines.push(`### ${SEVERITY_ICON[e.severity]} ${BADGE[e.verdict]} — ${e.claimType} (${e.location})`);
      lines.push(`> "${e.claimText}"`);
      lines.push("");
      lines.push(e.explanation);
      lines.push(`\n\`\`\`\n${e.evidenceExcerpt}\n\`\`\``);
      lines.push("");
    }
  }

  lines.push("## All claims");
  lines.push("");
  lines.push(`| Step | Claim type | Verdict | Location |`);
  lines.push(`|---|---|---|---|`);
  for (const e of receipt.entries) {
    lines.push(`| ${e.stepId} | ${e.claimType} | ${BADGE[e.verdict]} | ${e.location} |`);
  }

  return lines.join("\n");
}
