Throwaway diagnostics from the 2026-09-11 session that root-caused the phase-anchor
collapse (see ../2026-09-11-phase-anchor-collapse.md).

Saved because `__sweep` is a reusable harness for sweeping phase-detection parameters
across the real-clip fixtures, which is likely useful when choosing the hysteresis
threshold. Renamed `.ts.txt` so vitest does not collect them, and moved out of
`pipeline/test/` because they import `node:fs` — `pipeline/` must stay pure.

**Their output was never verified.** Treat them as a starting point to re-run, not as
evidence.
