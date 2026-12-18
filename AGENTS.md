# Interleaf Agent Guide

## Brand & Design Decisions
- Before changing UI, CSS, layout, or visual components, read `DESIGN.md` — its tokens, contrast, accessibility, and component rules are mandatory across Landing, Reader, Omnibox, Graph View, Docs, and the native iOS app (`ios/`).
- Before writing copy, docs, UI, or visuals, read `brand/INDEX.md` and open only the files whose `for` line matches your task.

## Cross-Platform UI/UX Parity (Web & Native iOS)
- Every time you make a Web Reader, Omnibox, Raw `.leaf`, or Study Controls UI/UX change (`src/`), explicitly evaluate whether the same design improvement, feature, or interaction should also be ported to the native SwiftUI iOS app (`ios/Interleaf/`) — and vice versa.
- Adapt patterns idiomatically for mobile rather than blindly mirroring desktop chrome (e.g., native bottom sheets instead of cramped floating popovers, `InterleafHaptics` for tactile feedback, keyboard-open state handling across all inputs, and iOS Liquid Glass).
- When `ios/Interleaf/` is modified, verify with `mise run ios:test` (and run `mise run ios:proj` if Swift files were added or removed).

## Verification
Run `bun run check` to verify TypeScript, conformance vectors, Rust tests, production build, and agentic checks.

## Shipping & Trunk-Based Development
- Prefer trunk-based development on `main`.
- After verifying changes with `bun run check`, prefer committing, pushing to `main`, and deploying production (`bun run deploy`) unless there is a strong reason not to (e.g., an experimental/breaking change, failing check, or explicit request to hold).
