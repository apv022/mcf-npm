# Changelog

## 1.2.0-rc.1 (not released)

Supports the 1.2-rc.1 candidate of MCF beside 1.0 and 1.1. The candidate can change.

- Reads and validates 1.2-rc.1 packages: `figure` and `steps` blocks, the question
  types `expression`, `matrix`, `manipulative`, `observation`, and `code`, and
  `feedback_cases`. Validation uses the published schemas.
- Evaluates the new question types (`mcf-npm/evaluate`).
- New runtime for figures (`mcf-npm/interactive`, `figures.js`, `figures.css`):
  plots, diagrams, 3D scenes, flow graphs, timelines, circuits, tables, and models
  that run in time; worked examples; inputs for the new question types.
- Compiled 1.2 pages are interactive offline and keep the static fallback for
  readers without scripts and for print. They hold their data in JSON blocks, so
  that they work with `script-src 'self'`; 1.0 and 1.1 pages are unchanged there.
- `mcf downlevel` writes an MCF 1.1 package.
- The static reader has dark colours and wide tables scroll on small screens.
- Archives are read strictly.
- Follows the corrected candidate (mcf-spec `e7d70a7`): limits on ticks and feedback
  cases, faults of every sound part of a figure, missing files in rich content before
  expressions, and the edges of 1.1 output.
- Follows mcf-spec `ce1e649`: an observation of a repeated definition is no second fault, and
  plain text in 1.1 output has no spaces at its ends.
- A figure or steps block with an optional extension stays in the lesson.
- A `repeat` with bounds beyond 2^53 no longer runs forever, and the work of drawing
  a figure once is bounded.
- Links to packaged SVG and HTML files download them instead of opening a page that
  could run scripts. Points of pending questions count as available.

## 1.1.0

- Added exact manifest-first dispatch for MCF 1.0 and MCF 1.1.
- Added all MCF 1.1 package kinds, questions, activities, metadata, assets,
  extensions, safe ZIP reading, and closed package-set resolution.
- Added structured diagnostics, inspect/capabilities commands, JSON output,
  expected-version checks, documented exit codes, and remote policy opt-in.
- Preserved directory and standalone HTML compilation and corrected asset/content
  fidelity in both modes.
- Added direct canonical conformance tests and explicit static-reader fallbacks.
- Expanded public discriminated models and package APIs.
