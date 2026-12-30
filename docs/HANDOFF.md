# Handoff

State of branch `mcf-1.2-candidate`, package version `1.2.0-rc.1`, not published.

## Done

- MCF 1.2-rc.1: parser, schemas, evaluator, `downlevel`, conformance cases (`npm test`, 100 tests); follows mcf-spec `ce1e649`,
  every candidate case that applies to an implementation.
- Runtime for figures, worked examples, and question inputs (`src/interactive`), used by the static
  reader through `src/reader/runtime12.ts` and exported for other hosts. See `docs/figures.md`.
- Browser checks (`browser/figures`, 536 checks) on all 16 lessons of the showcase course. Slowest
  slider change: the surface, about 15 ms with layout; the median of all controls is about 3 ms.
- The tarball was installed in a scratch project, type-checked with `bundler` and `nodenext`
  resolution, bundled with esbuild for the browser, and used to parse the showcase course, render a
  lesson, and mount its figure in Chromium.

## Decisions

- The runtime has no dependency and no framework: a host such as Theoria passes its own renderer for
  Markdown and TeX, and the elements that hold the static form.
- Pages of 1.2 courses keep their data in JSON blocks, so that no inline script is needed. Pages of
  1.0 and 1.1 courses still set `window.MCF_COURSE`, because the parity check of mcf-python looks for it.
- `player12.js` is separate from `player.js`: older courses do not pay for the runtime.
- A learner's change of a figure answers its `manipulative` question; a change by the host does not.
- Names of marks take the colour of their mark, mixed with the ink for contrast.
- One drawing of a figure may cost 20,000,000 operations (`DRAWING_OPERATIONS`, twice the least that
  Section 35 asks for); beyond it the static form returns with the reason. YAML of 1.2 may nest 64 deep.
- A question with points that a person must grade counts as available, and nothing passes before it.
- `capabilities` claims no conformance class until every rule of a class is covered.

## Using it in hosted Theoria

`mcf-npm/package` in a browser needs the same replacements as 1.1.0: `node:fs/promises` (`readFile`,
`realpath`, `stat`), `node:path`, `node:crypto` (`createHash`), and `package-reader.js`
(`openPackageSource`, `validPackagePath`). The shims of `packages/mcf-browser` in Theoria work as
they are. `mcf-npm`, `/features`, and `/downlevel` are for Node only.

Figures are in `activity.blocks` of the parsed lesson. A dataset with a `source` needs its file:
pass the text in `datasets`. Mount after the static HTML is in the page, never on the server.

## Open

- Tested in Chromium only. Firefox, Safari, a real phone, and a screen reader are still to do.
- Right-to-left pages are not tested.
- The questions about the text of the candidate are settled as of `ce1e649`. If the candidate changes, run
  `scripts/sync-spec.mjs`, then `npm test`.
- A repeated option ID hides a missing file in the same question; Section 37.1 puts both in one stage, and mcf-go,
  mcf-python, and the reference checker report both. No case covers it.
- Theoria (`feature/mcf-1.2`) vendors a tarball of `57a5360`. The commit after it changes two codes for faulty figures and
  the spaces at the ends of plain text in `downlevel`; `figures.js` and `figures.css` have the same bytes.
- KaTeX is 0.16; a low-severity advisory (GHSA-238p-pmpm-9mq7, prototype pollution and `trust`) covers
  versions up to 0.18.1. This package passes `trust: false`. Moving to 0.19 needs a look at all formulas.
- `mcf-python` still has the 1.1 reader; `npm run sync:python-reader` copies only that one.
