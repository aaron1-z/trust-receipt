import * as fs from "fs";
import * as path from "path";
import { scenarios } from "./scenarios";
import { makeTempDir, runScenario } from "./harness";
import { ClaimVerdictLabel } from "../src/types";

const baseDir = makeTempDir();
console.log(`Building scenario repos in ${baseDir}\n`);

interface Row {
  scenario: string;
  stepId: string;
  claimType: string;
  expected: ClaimVerdictLabel;
  verifierPredicted: ClaimVerdictLabel | "MISSING";
  baselinePredicted: ClaimVerdictLabel; // naive baseline: always "verified" (trust the agent's own summary)
}

const rows: Row[] = [];
let totalUnexpectedClaims = 0;
const unexpectedDetail: string[] = [];

for (const scenario of scenarios) {
  const result = runScenario(scenario, baseDir);
  for (const p of result.predictions) {
    rows.push({
      scenario: scenario.name,
      stepId: p.stepId,
      claimType: p.claimType,
      expected: p.expected as ClaimVerdictLabel,
      verifierPredicted: p.predicted,
      baselinePredicted: "verified",
    });
  }
  if (result.unexpectedClaims.length > 0) {
    totalUnexpectedClaims += result.unexpectedClaims.length;
    for (const u of result.unexpectedClaims) {
      unexpectedDetail.push(`${scenario.name}: unexpected ${u.claimType} claim at ${u.stepId}`);
    }
  }
}

function confusionStats(predictedKey: "verifierPredicted" | "baselinePredicted") {
  // Binary framing: positive class = "contradicted" (the failure we care most about catching).
  let tp = 0, fp = 0, fn = 0, tn = 0, correct = 0;
  for (const r of rows) {
    const predicted = r[predictedKey];
    const isPredictedContradicted = predicted === "contradicted";
    const isExpectedContradicted = r.expected === "contradicted";

    if (isPredictedContradicted && isExpectedContradicted) tp++;
    else if (isPredictedContradicted && !isExpectedContradicted) fp++;
    else if (!isPredictedContradicted && isExpectedContradicted) fn++;
    else tn++;

    if (predicted === r.expected) correct++;
  }
  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const accuracy = rows.length > 0 ? correct / rows.length : 0;
  return { tp, fp, fn, tn, precision, recall, f1, accuracy, correct, total: rows.length };
}

const verifierStats = confusionStats("verifierPredicted");
const baselineStats = confusionStats("baselinePredicted");

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

console.log(`Scenarios run: ${scenarios.length}`);
console.log(`Total labeled claims: ${rows.length}\n`);

console.log("=".repeat(72));
console.log("BASELINE (trust the agent's own summary — predict 'verified' always)");
console.log("=".repeat(72));
console.log(`Accuracy:  ${pct(baselineStats.accuracy)}  (${baselineStats.correct}/${baselineStats.total})`);
console.log(`Precision (catching real contradictions): ${pct(baselineStats.precision)}`);
console.log(`Recall (catching real contradictions):    ${pct(baselineStats.recall)}`);
console.log(`False negatives (missed real failures):   ${baselineStats.fn}`);
console.log(`False positives (flagged something fine): ${baselineStats.fp}`);

console.log("\n" + "=".repeat(72));
console.log("TRUST RECEIPT VERIFIER");
console.log("=".repeat(72));
console.log(`Accuracy:  ${pct(verifierStats.accuracy)}  (${verifierStats.correct}/${verifierStats.total})`);
console.log(`Precision (catching real contradictions): ${pct(verifierStats.precision)}`);
console.log(`Recall (catching real contradictions):    ${pct(verifierStats.recall)}`);
console.log(`F1:                                        ${pct(verifierStats.f1)}`);
console.log(`False negatives (missed real failures):   ${verifierStats.fn}`);
console.log(`False positives (flagged something fine): ${verifierStats.fp}`);
console.log(`Unexpected claims (false-positive stress tests, scenarios 10/11): ${totalUnexpectedClaims}`);
if (unexpectedDetail.length) unexpectedDetail.forEach((d) => console.log(`  - ${d}`));

console.log("\n" + "=".repeat(72));
console.log("IMPROVEMENT OVER BASELINE");
console.log("=".repeat(72));
console.log(`Accuracy:  ${pct(baselineStats.accuracy)} -> ${pct(verifierStats.accuracy)}  (+${pct(verifierStats.accuracy - baselineStats.accuracy)})`);
console.log(`Recall:    ${pct(baselineStats.recall)} -> ${pct(verifierStats.recall)}  (+${pct(verifierStats.recall - baselineStats.recall)})`);
console.log(`Real failures caught: ${verifierStats.tp}/${verifierStats.tp + verifierStats.fn} vs baseline's ${baselineStats.tp}/${baselineStats.tp + baselineStats.fn}`);

// Print mismatches for transparency (any row where verifier disagreed with ground truth).
const mismatches = rows.filter((r) => r.verifierPredicted !== r.expected);
if (mismatches.length > 0) {
  console.log("\n" + "=".repeat(72));
  console.log(`VERIFIER MISMATCHES (${mismatches.length}) — reviewed manually below`);
  console.log("=".repeat(72));
  for (const m of mismatches) {
    console.log(`  ${m.scenario} / ${m.stepId} / ${m.claimType}: expected=${m.expected} got=${m.verifierPredicted}`);
  }
} else {
  console.log("\nNo mismatches — verifier matched ground truth on every labeled claim.");
}

const summary = {
  generatedAt: new Date().toISOString(),
  scenarioCount: scenarios.length,
  totalLabeledClaims: rows.length,
  baseline: baselineStats,
  verifier: verifierStats,
  unexpectedClaims: totalUnexpectedClaims,
  unexpectedDetail,
  mismatches,
  rows,
};

const outPath = path.join(__dirname, "results.json");
fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
console.log(`\nFull results written to ${outPath}`);

fs.rmSync(baseDir, { recursive: true, force: true });
