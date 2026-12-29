# Testing

Run `npm ci`, `npm run format:check`, `npm run lint`, `npx tsc --noEmit`,
`npm test`, and `npm run test:browser`. `npm test` covers units, parsers,
validation, canonical conformance, compilation, and normalized parity.
Playwright performs real learner interactions.

`npm run test:figures` compiles the showcase course of the specification
(`MCF_SPEC_ROOT`, default `test/vendor/mcf-spec`) and works it in Chromium
(`MCF_CHROMIUM`, `/tmp/chromium`, or Playwright's own) under a strict content
security policy. `node browser/figures/run.mjs --only survey,touch --shots DIR`
runs parts and writes pictures of every figure. The parts:

- `survey`: every lesson at 360 and 1280 px, light and dark: figures mounted, no
  overflow, no console message, no policy violation.
- `controls`, `touch`: every control kind by keyboard, mouse, and touch.
- `questions`: every new question of the course, wrong and right.
- `conditions`: no scripts, one file offline, reduced motion, 320 px, large text.
- `host`: the bundle in a foreign page; failures keep the static content.
- `speed`: time from a slider change to the finished layout, for every control.

The shared four-way suite is run from
`../examplecourses/browser-tests` with `npm test`; it targets Node/Python tree
and one-file outputs with one data-driven scenario. Compilation-success tests
prove only that files were written. They do not prove correct learner behavior.
