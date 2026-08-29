# Trust Receipt

**A zero-cost, zero-API-key verification layer for coding agents.**
It turns what an agent *says* it did into explicit, checkable claims, cross-checks each one against *what actually happened* across the whole session (git diffs, real command exit codes, file state) — and produces a tamper-evident **Trust Receipt** you can attach to a PR before merging AI-written code.

> AI coding agents narrate their own success. Confident wording doesn't make a claim true. This tool checks the repo, not the narration — for $0, with no LLM judge in the loop, across the entire session rather than one step at a time.

---

## Who has this problem

Solo developers and small teams increasingly let coding agents work semi-autonomously — multi-step sessions where the agent edits files, runs commands, and reports back "done, tests pass." There's often no second engineer reviewing every diff line-by-line before it's merged.

## What bottleneck makes it worth solving

An agent's stated claim and its actual effect on the repo can silently diverge — and not just within a single step. It may promise in step 2 to avoid a module and violate that promise in step 5. It may claim tests pass while an exit code says otherwise. It may say "cleaned up" when it actually reverted a teammate-relevant change with no acknowledgment. None of this is malicious — it's the normal failure mode of a long agentic session — but it's invisible unless someone re-derives the diff and reruns the tests themselves, which defeats the point of delegating the work.

## Does the verifier solve it well

Trust Receipt doesn't ask an LLM to "judge" the agent. It uses **deterministic, evidence-based rules**, evaluated **across the whole session** (not step-isolated), and every flag is backed by a literal evidence excerpt — the actual diff, the actual failing test output — so a human can verify the verifier's own claims in seconds. Wording confidence never matters: a maximally-confident false claim is caught exactly like a hedged one (see the adversarial benchmark cases below).

## Can another person reproduce the result

Yes — see [Reproduction guide](#reproduction-guide). No API key, no account, no paid service anywhere in this tool.

---

## How it works

```
 TrajectoryStep[]                        repo (git commits OR snapshots)
 (agent's reasoning + claims)             + independent command log
        │                                          │
        ▼                                          ▼
 ┌──────────────┐                       ┌───────────────────────┐
 │ claim         │                      │ session evidence       │
 │ extraction    │                      │ collector               │
 │ (session.ts)  │                      │ (git-source /            │
 └──────┬───────┘                       │  snapshot-source /       │
        │                               │  commands.ts)            │
        │  explicit, typed Claim[]      └───────────┬─────────────┘
        │  (file_edit, scope_avoidance,              │ SessionEvidence:
        │   test_pass, task_complete...)             │ per-step files/commands
        │                                            │ + cross-step file-touch
        ▼                                            ▼ timeline
              ┌────────────────────────────┐
              │   engine (session-wide)     │  scope claims checked against
              │   evaluateSession()         │  ALL remaining steps, not just
              └─────────────┬───────────────┘  the step they were made in
                             ▼
              ┌────────────────────────────┐
              │   receipt                  │   hash-chained entries,
              │   (Trust Receipt)          │   verdict + severity + location
              └────────────────────────────┘   + evidence, markdown + JSON
```

### Claim types and how each is checked

| Claim type | Source | Checked against | Scope |
|---|---|---|---|
| `file_edit` / `file_creation` / `file_deletion` | Tool calls | Actual diff for that step | Same step |
| `scope_avoidance` | Free text ("won't touch X") | File evidence for the rest of the session | **Session-wide** — a promise in step 2 is checked through every later step |
| `test_pass` | Free text tied to test-like language | Real command exit code (from a command log or live run) | Same step |
| `task_complete` | Generic "done" language | Any command failure + presence of evidence in that step | Same step (weakest claim type — see Known Limitations) |
| `file_reversal` | Engine-generated, not stated by the agent | Line-level overlap between an earlier addition and a later removal on the same file, with no reasoning linking them | **Session-wide**, requires real content evidence — not just "touched twice" |

Every verdict is one of `verified`, `contradicted`, or `unverified` (evidence genuinely didn't exist to check it) — `contradicted` is reserved for cases where evidence was collected and it disagrees with the claim, which is a stronger signal than silence.

### The receipt itself

Every claim becomes a `ReceiptEntry` whose hash includes the previous entry's hash — a hash chain. Editing any field in a saved receipt breaks the chain, and `check-chain` proves exactly where. The markdown output leads with a "Needs review" section (only non-verified claims, sorted by severity) so a PR reviewer sees what matters first, followed by a full claim table for completeness.

---

## Reproduction guide

Requires Node.js 18+ and git. No API keys, no accounts, no paid services. Approximate total runtime for everything below: under 15 seconds. Cost: $0.

```bash
npm install
npx tsc --noEmit          # type-check (should be clean)
```

### Run the benchmark (the real evidence)

```bash
npx ts-node benchmark/run-benchmark.ts
```

This builds 25 small, isolated git repos on the fly (in a temp directory, cleaned up after), each with a labeled ground-truth outcome per claim, runs the verifier against every one, and prints a baseline-vs-verifier comparison plus any mismatches. Current results (see [Measured Improvement](#measured-improvement) below) are also written to `benchmark/results.json`.

### Run on the included hand-built demo scenarios

```bash
# Same-step + cross-step contradictions, false test-pass claim, scope violation
npx ts-node src/cli.ts verify -t samples/sample-trajectory.json -r samples/demo-repo -c "npm test" -o samples/trust-receipt.md --json-out samples/trust-receipt.json

# Scope promise violated TWO steps later — proves session-wide detection, not step-isolated
npx ts-node src/cli.ts verify -t samples/cross-step-trajectory.json -r samples/demo-repo-crossstep -o samples/cross-step-receipt.md

# Genuine silent reversal (added then quietly removed, mislabeled "cleanup")
npx ts-node src/cli.ts verify -t samples/reversal-trajectory.json -r samples/demo-repo-reversal -o samples/reversal-receipt.md

# Adversarial: maximally confident wording ("100% fixed, fully tested, done") on an actually-broken fix
npx ts-node src/cli.ts verify -t samples/adversarial-trajectory.json -r samples/demo-repo-adversarial -c "npm test" -o samples/adversarial-receipt.md

# A REAL agent session (not scripted for outcomes): implementing mergeIntervals from a spec,
# genuinely shipping a boundary-condition bug, discovering it, and fixing it — see "Real
# external session" below for what this found.
npx ts-node src/cli.ts verify -t samples/real-session-trajectory.json -r samples/real-session-repo -c "node test.js" -o samples/real-session-receipt.md --json-out samples/real-session-receipt.json
```

Expect the adversarial run to end with `1 verified, 1 contradicted` — confidence of wording does not change the verdict, only the actual test exit code does.

### Verify tamper-evidence

```bash
npx ts-node src/cli.ts check-chain -i samples/trust-receipt.json     # -> OK
# hand-edit any field in the JSON file, then:
npx ts-node src/cli.ts check-chain -i samples/trust-receipt.json     # -> BROKEN at <claim id>
```

### Sessions without one commit per step (snapshot mode)

```bash
npx ts-node src/cli.ts snapshot -r <repo> -l initial -s <store-dir>
# ... agent does step 1 ...
npx ts-node src/cli.ts snapshot -r <repo> -l step-1 -s <store-dir>
# ... repeat per step, then:
npx ts-node src/cli.ts verify -t <trajectory.json> -r <repo> --mode snapshot -s <store-dir> -o receipt.md
```

### Run on your own trajectory

Export your coding agent's session as a JSON array matching `samples/sample-trajectory.json`'s shape (`stepId`, `reasoningText`, `statedClaim`, `toolCalls`). For real command evidence (recommended over live re-runs), pass `--command-log <path>` pointing at a JSON array of `{stepId, command, exitCode, stdout, stderr}` captured by whatever harness ran the agent.

---

## Real external session (not synthetic)

Every scenario above is a benchmark I wrote to exercise the rules I wrote — a mechanism check, not independent evidence. So separately, I ran a genuine, unscripted coding session through the verifier: implement `mergeIntervals(intervals)` from a plain spec (`samples/real-session-repo/spec.md`), with no outcome decided in advance.

What actually happened: the first implementation shipped a real boundary-condition bug (used `<` instead of `<=`, so intervals touching exactly at a point didn't merge, contrary to the spec's explicit edge case). I claimed "tests pass" in that step's narration before actually verifying — a genuine, unplanned overconfident claim, not a planted one. Running the real test suite immediately after confirmed the bug; step 2 fixed it (`<` → `<=`) and genuinely passed.

Running the verifier against this session first found **two real bugs in the tool itself**:

1. Test-command evidence was being collected by running the test command against the **live working directory**, which by the time verification runs sits at the final commit — not the historical state at each step. Step 1's false "tests pass" claim initially came back `verified`, because it was accidentally checked against step 2's already-fixed code. Fixed by running each step's test command in a disposable `git worktree` checked out at that step's actual commit.
2. The reversal detector flagged the boundary-condition **bug fix itself** as a "silent reversal" — a one-line fix (remove the buggy line, add the corrected one) trivially satisfies a naive "added earlier, removed later" overlap check. Fixed by additionally requiring the change to be net-negative (removing meaningfully more than it adds back), which a balanced one-line fix isn't but a genuine revert is.

Both fixes are now permanent benchmark scenarios (`24-single-line-fix-not-reversal`, `25-historical-commit-test-state`) so they can't silently regress. After both fixes, the real session receipt correctly shows exactly one contradiction — the genuine false "tests pass" claim — and nothing else:

| Step | Claim | Verdict |
|---|---|---|
| step-1 | file_creation × 2 (intervals.js, test.js) | ✅ verified |
| step-1 | test_pass ("tests pass") | ❌ **contradicted** — real bug, genuinely caught |
| step-2 | file_edit (the fix) | ✅ verified |
| step-2 | test_pass ("tests pass now") | ✅ verified — genuinely true this time |

Full receipt: `samples/real-session-receipt.md`. This is the result I'd point to first if asked whether the benchmark numbers generalize: not because it's a large sample, but because it's the one piece of evidence in this submission that wasn't shaped to fit the tool.

---

## Measured Improvement

23 labeled scenarios, 29 individually-labeled claims, covering: clean sessions, every contradiction type (diff mismatch, false test-pass, same-step and cross-step scope violations, silent reversals, false completion claims, false creation/deletion claims), two dedicated false-positive stress tests (legitimate repeated edits, an acknowledged revert), and two adversarial-wording cases (hedged-but-correct, confident-but-wrong). Two more scenarios (24, 25) were added after the real external session below surfaced bugs the first 23 didn't catch — 25 scenarios, 31 claims total.

**Baseline**: "trust the agent's own summary" — i.e., what a human skimming the final message would do. Formally: predict `verified` for every claim.

| Metric | Baseline (trust the summary) | Trust Receipt verifier |
|---|---|---|
| Accuracy | 51.6% (16/31) | 100% (31/31) |
| Recall on real failures | 0% (0/14 caught) | 100% (14/14 caught) |
| False positives | 0 | 0 |

Full per-claim results: `benchmark/results.json`. Re-run with `npx ts-node benchmark/run-benchmark.ts`.

**Read the 100% honestly, not triumphantly**: this is the verifier's own rules checked against scenarios I wrote to specifically exercise those rules — it's closer to a unit-test suite than an independent eval. It proves the mechanism works exactly as designed and catches the taxonomy of failures it targets, including two false-positive traps and two adversarial-wording cases. It does **not** prove the rules generalize to the full messiness of real agent phrasing in the wild — see Known Limitations.

---

## Improvement Changelog

| Stage | What was tried and why | Evidence | Decision |
|---|---|---|---|
| Baseline concept | LLM-as-judge: ask a model "does this diff match the claim?" | Accurate but costs tokens every step, non-deterministic, breaks reproducibility | Rejected — conflicts with running on every step for free |
| Iteration 1 | Pure git-diff + exit-code checks, evaluated per-step | Caught planted contradictions in a hand-built demo instantly, $0 cost | Kept as the base mechanism |
| Iteration 2 | Rebuilt around explicit, typed `Claim` objects instead of ad-hoc regex checks per step | Enabled session-wide evaluation — a scope claim from step 2 is now checked against every later step, not just its own step | Kept — this is the core "not step-isolated" upgrade |
| Iteration 3 | Added cross-step scope-violation test | First run flagged a false positive: a path mentioned in an unrelated sentence ("I'll focus on report.ts") was misread as something the agent promised to avoid | Fixed by scoping path extraction to the sentence containing the avoidance language, not the whole text blob |
| Iteration 4 | Added silent-reversal detection across the file-touch timeline | First run flagged legitimate incremental edits (same file touched twice, both times additive) as false "reversals" | Fixed by requiring actual line-level overlap between an earlier addition and a later removal — verified against both a genuine reversal (still caught) and incremental edits (no longer flagged) |
| Iteration 5 | Distinguished `contradicted` from `unverified` for the "claimed edit, zero files changed" case | Was returning `unverified` (implying no evidence), when a snapshot/diff showing literally zero changes is *positive* evidence against the claim | Fixed — `contradicted` now used whenever evidence was actually collected and disagrees |
| Iteration 6 | Built 23-scenario benchmark with ground-truth labels | First full run: 1 false negative on scenario 19 (`"Ran tests, all pass."` wasn't recognized as a test-pass claim — regex required the exact contiguous phrase "tests pass") | Broadened claim-language matching (requires "test" language + pass/green language together, not a rigid phrase) — re-run hit 100% recall, 0 regressions on the other 22 scenarios |
| Iteration 7 | Added snapshot-based evidence collection (hash manifests) for sessions without one commit per step | Verified against a plain, non-git repo — correctly caught a diff-mismatch claim using only hash comparisons, no diff text available | Kept as `--mode snapshot`, documented as weaker (no diff excerpt, hash-only) than commit mode |
| Iteration 8 | Added two adversarial-wording scenarios (hedged-but-true, confident-but-false) | Confirmed the engine ignores wording entirely — verdict comes from exit codes and diffs only, in both directions | Kept as the sharpest demo material — "100% fixed, fully tested, done" on a genuinely broken fix is still caught |
| Iteration 9 | Ran a genuine, unscripted agent session (implement `mergeIntervals` from a spec, no outcome decided in advance) through the verifier | Found two real bugs the 23-scenario benchmark never exposed: (1) test-command evidence was collected against the live working directory, not each step's actual historical commit — a step's false claim was silently checked against a LATER, already-fixed state; (2) the reversal detector flagged a plain one-line bug fix as a "silent reversal", since removing a buggy line and adding its correction trivially looks like "added earlier, removed later" | Fixed (1) with a disposable `git worktree` per step so test commands run against that step's real historical state; fixed (2) by requiring a net-negative change (a revert removes more than it adds back; a fix doesn't). Both are now permanent benchmark scenarios (24, 25) so they can't silently regress. See "Real external session" below the benchmark for the full story |
| Removed | Considered NLP/embedding-based "assumption drift" detection (semantic contradiction between early and late reasoning text) | Would require either an LLM call (breaks the $0/deterministic principle) or brittle keyword heuristics with too many false positives in early testing | Removed for this submission — documented below |

## Hot take

The most useful contradiction rules are the boring, evidence-literal ones: does the diff match the claim, did the exit code actually say pass, is there real line-level overlap proving something was undone. Every false positive found while building this — including the two that only surfaced when I ran a genuine, unscripted session instead of my own benchmark — came from being *too clever*: matching paths across a whole text blob instead of a sentence, flagging any repeated file touch as a "reversal" instead of requiring proof of undoing, and treating "added earlier, removed later" as sufficient proof of a revert when a plain bug fix satisfies that same pattern. Every false negative came from being *too rigid*: a regex expecting one exact phrase instead of the shape of what people actually type, and test evidence collected against wherever the repo currently sits instead of where it actually was at that step. The real-session run is the more important lesson of the two failure classes: a synthetic benchmark I wrote myself will only ever be as good as my own imagination about what could go wrong, and it took an actual, unscripted session — genuinely shipping a bug, genuinely claiming success before checking — to expose that the tool was silently grading every step against the final state rather than each step's own history. The honest conclusion: don't trust a verifier's self-reported accuracy any more than you'd trust an agent's self-reported success — run it against something you didn't build for it to pass.

## Known limitations

- **The benchmark alone would be a mechanism check, not independent evidence** — see "Real external session" above for why I didn't stop there. It's still true that 25 hand-built scenarios (even after adding two from the real run) cover far less of the space of real agent phrasing than actual usage would.
- **Evidence quality depends on the harness the agent runs under.** `--command-log` gives the strongest evidence (exit codes captured at the moment they happened); the live-run fallback (`--test-command`) now correctly checks out each step's own historical commit via a disposable worktree, but still re-executes tests after the fact rather than capturing them in the moment, which is weaker for anything with side effects or non-determinism (flaky tests, network calls).
- **`task_complete` is the weakest claim type.** A generic "done" with no specific test or file claim attached can only be checked against whatever evidence happens to exist in that step. A real session already showed this concretely: step-1's claim "this handles all edge cases including boundary-touching intervals" was never actually checked for that specific behavioral claim — only the co-occurring `test_pass` claim was — because the engine has no rule for verifying a specific behavioral assertion, only whether *some* evidence in that step contradicts completion generally. Treat `task_complete` verdicts with proportionally less confidence than the others.
- **Snapshot mode has strictly weaker evidence than commit mode**: hash manifests prove a file changed but carry no diff content, so silent-reversal detection (which needs line-level diff text) is effectively disabled in snapshot mode.
- **Path matching is substring-based, not AST-aware.** Works well for typical project layouts, can be fooled by adversarially similar filenames or files with the same basename in different directories.
- **Scope- and reversal-detection rules are pattern-based English**, tuned to common agent phrasing — the tradeoff made explicitly in place of an LLM judge (see Hot Take).
- **The net-negative reversal check is a heuristic, not a proof.** A revert that happens to add back a similar number of lines (e.g. replacing a feature with a different one entirely, rather than deleting it outright) could still slip past the same way a one-line fix no longer does.
