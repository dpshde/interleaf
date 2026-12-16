# Interleaf Agent Guide

## Brand & Design Decisions
Before writing copy, docs, UI, or visuals, read `brand/INDEX.md` and open only the files whose `for` line matches your task.

## Verification
Run `bun run check` to verify TypeScript, conformance vectors, Rust tests, production build, and agentic checks.

## Shipping & Trunk-Based Development
- Prefer trunk-based development on `main`.
- After verifying changes with `bun run check`, prefer committing, pushing to `main`, and deploying production (`bun run deploy`) unless there is a strong reason not to (e.g., an experimental/breaking change, failing check, or explicit request to hold).
