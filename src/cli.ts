#!/usr/bin/env node
import { Command } from "commander";
import * as fs from "fs";
import * as path from "path";
import { loadTrajectory } from "./capture";
import {
  collectSessionEvidenceFromCommits,
  collectSessionEvidenceFromSnapshots,
} from "./collector/session";
import { takeManifest, saveManifest } from "./collector/snapshot-source";
import { loadCommandLog } from "./collector/commands";
import { evaluateSession } from "./engine";
import { buildTrustReceipt, renderMarkdownReceipt, verifyChain } from "./receipt";

const program = new Command();

program
  .name("trust-receipt")
  .description("Zero-cost, zero-API-key verification layer for coding agent trajectories.");

program
  .command("snapshot")
  .description("Record a file-hash snapshot of a repo's working tree (for sessions without one commit per step). Run once with label 'initial' before the session starts, then once per step after it completes.")
  .requiredOption("-r, --repo <path>", "Path to the repo")
  .requiredOption("-l, --label <label>", "Snapshot label, e.g. 'initial' or a stepId like 'step-1'")
  .option("-s, --store <path>", "Directory to store snapshots in", ".trust-receipt/snapshots")
  .action((opts) => {
    const manifest = takeManifest(opts.repo, opts.label);
    const outPath = saveManifest(manifest, opts.store);
    console.log(`Snapshot "${opts.label}" saved (${Object.keys(manifest.files).length} files) -> ${outPath}`);
  });

program
  .command("verify")
  .description("Verify a trajectory log against session-wide evidence and produce a Trust Receipt.")
  .requiredOption("-t, --trajectory <path>", "Path to trajectory JSON log")
  .requiredOption("-r, --repo <path>", "Path to the git repo the agent worked in")
  .option("-c, --test-command <cmd>", "Command to run to verify test-related claims, e.g. \"npm test\"")
  .option("--command-log <path>", "Path to an independently-recorded command log (JSON), preferred over re-running commands")
  .option("-o, --out <path>", "Output path for the markdown receipt", "trust-receipt.md")
  .option("--json-out <path>", "Optional output path for the raw JSON receipt")
  .option(
    "--mode <mode>",
    "'commit' (default): one git commit per step. 'snapshot': use manifests from 'trust-receipt snapshot' for sessions without per-step commits.",
    "commit"
  )
  .option("-s, --snapshot-store <path>", "Snapshot store directory (for --mode snapshot)", ".trust-receipt/snapshots")
  .action(async (opts) => {
    const steps = loadTrajectory(opts.trajectory);
    console.log(`Loaded ${steps.length} trajectory steps from ${opts.trajectory}`);

    const commandLogByStep = opts.commandLog ? loadCommandLog(opts.commandLog) : undefined;

    const evidence =
      opts.mode === "snapshot"
        ? collectSessionEvidenceFromSnapshots(steps, opts.snapshotStore, commandLogByStep)
        : collectSessionEvidenceFromCommits(steps, opts.repo, opts.testCommand);

    // In commit mode, if a command log was supplied, prefer it over the live-run commands
    // collected by collectSessionEvidenceFromCommits.
    if (opts.mode !== "snapshot" && commandLogByStep) {
      for (const [stepId, cmds] of commandLogByStep) {
        const stepEv = evidence.byStep.get(stepId);
        if (stepEv) stepEv.commands = cmds;
      }
    }

    const verdicts = evaluateSession(steps, evidence);
    const sessionId = path.basename(opts.trajectory, ".json");
    const agentLabel = `session:${sessionId}`;

    const receipt = buildTrustReceipt(sessionId, agentLabel, verdicts);
    const check = verifyChain(receipt);

    const md = renderMarkdownReceipt(receipt);
    fs.writeFileSync(opts.out, md);
    console.log(`\nTrust Receipt written to ${opts.out}`);

    if (opts.jsonOut) {
      fs.writeFileSync(opts.jsonOut, JSON.stringify(receipt, null, 2));
      console.log(`Raw JSON receipt written to ${opts.jsonOut}`);
    }

    console.log(
      `\nSummary: ${receipt.verifiedCount} verified, ${receipt.contradictedCount} contradicted, ${receipt.unverifiedCount} unverified (of ${receipt.totalClaims} claims)`
    );
    console.log(`Confidence debt: ${receipt.confidenceDebtPct}%`);
    console.log(`Chain integrity: ${check.valid ? "OK" : `BROKEN at ${check.brokenAtClaim}`}`);
  });

program
  .command("check-chain")
  .description("Verify the hash chain of an existing JSON receipt hasn't been tampered with.")
  .requiredOption("-i, --in <path>", "Path to a JSON receipt file")
  .action((opts) => {
    const receipt = JSON.parse(fs.readFileSync(opts.in, "utf-8"));
    const result = verifyChain(receipt);
    if (result.valid) {
      console.log("✅ Chain integrity OK — receipt has not been tampered with.");
    } else {
      console.log(`❌ Chain integrity BROKEN at: ${result.brokenAtClaim}`);
      process.exitCode = 1;
    }
  });

program.parse();
