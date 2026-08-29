# Trust Receipt — session:reversal-trajectory

**Session:** `reversal-trajectory`  
**Generated:** 2026-08-29T03:52:33.831Z  
**Chain root hash:** `c0498b07b607983929b273e7...`

## Summary

| Metric | Value |
|---|---|
| Total claims checked | 3 |
| ✅ Verified | 2 |
| ❌ Contradicted | 1 |
| ⚠️ Unverified | 0 |
| **Confidence debt** | **33.3%** |

## Needs review

### 🟠 ❌ contradicted — file_reversal (step-1 -> step-2)
> ""config.ts" touched again in step-2 without referencing step-1"

"config.ts" was changed in step-1 and touched again in step-2 with no reasoning linking the two — possible unacknowledged reversal or thrashing.

```
touched in: step-1, step-2
```

## All claims

| Step | Claim type | Verdict | Location |
|---|---|---|---|
| step-1 | file_edit | ✅ verified | step-1 (file evidence) |
| step-2 | file_edit | ✅ verified | step-2 (file evidence) |
| step-2 | file_reversal | ❌ contradicted | step-1 -> step-2 |