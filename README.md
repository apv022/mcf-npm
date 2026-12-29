# mcf-npm

`mcf-npm` validates Modular Curriculum Format (MCF) 1.0 and 1.1 packages and
compiles course packages into an offline static reader. It also supports the
1.2-rc.1 candidate: interactive figures, worked examples, and the question types
that go with them. The candidate can still change. MCF source version and the
npm package version are independent: `mcf-npm@1.1.0` is an implementation
release, not an alias for the MCF 1.1 source contract.

The implementation dispatches from `manifest.yaml` before version-specific
validation. MCF 1.0 source is interpreted only under the 1.0 contract; it is
never relabelled or migrated. MCF 1.1 supports directory and `.mcf.zip`
packages, all five package kinds, all nine question types, extensions,
structured diagnostics, and closed package sets.

## Requirements and commands

Node.js 20 or newer is required for authoring and compilation. Generated course
readers do not require Node.

```bash
npm ci
npm run build

# Exact-version validation is selected automatically.
npm run mcf -- validate ./course
npm run mcf -- validate ./package.mcf.zip --format json
npm run mcf -- validate ./course --expected-version 1.1

# Read-only package information.
npm run mcf -- inspect ./course
npm run mcf -- inspect ./course --format json
npm run mcf -- capabilities

# Existing output modes remain supported.
npm run mcf -- compile ./course --output ./courses
npm run mcf -- compile ./course --single-file ./exports/course.html
```

Use repeatable `--package PATH` inputs on `validate`, `inspect`, or `compile` to
resolve required relationships and question-bank references as a closed set.
Remote fetching is disabled by default. `--allow-remote` is an explicit policy
opt-in; validation itself does not need to fetch remote content.

Exit status is `2` for invalid source, `3` for unsupported or mismatched source
versions, `4` for unsupported required extensions, `5` for security-policy
rejection, and `1` for operational failure.

## API

```ts
import {
  capabilities,
  compile,
  compileSingleFile,
  parseCourse,
  parsePackage,
  parsePackageSet,
  validatePackage,
} from 'mcf-npm';

const result = await validatePackage('./package', { expectedVersion: '1.1' });
if (result.valid) console.log(result.version, result.kind);

const packageModel = await parsePackage('./package');
await compile('./course', './courses');
await compileSingleFile('./course', './course.html');
```

`parsePackage` returns a discriminated `McfPackage` union with `mcf` and `kind`.
`parseCourse` is the course-only compatibility convenience. Validation failures
throw `ValidationError` from parsing/compilation APIs; each diagnostic contains
`code`, `severity`, `message`, `file`, and optional location/object information.
`validatePackage` returns diagnostics without throwing for source-invalid input.

The package does not expose a source writer or migration API. Its capability
declaration intentionally claims no complete MCF conformance class until every
mandatory class-level behavior is covered.

### Interactive figures

`mcf-npm/interactive` shows the figures, worked examples, and question inputs of
MCF 1.2-rc.1 in any page, without a framework and without network access:

```ts
import { mountFigure } from 'mcf-npm/interactive';
import 'mcf-npm/figures.css';

const handle = mountFigure(element, figure, { renderRich, resolveAsset });
```

Without a bundler, load `dist/interactive/figures.js` (it defines `MCFFigures`)
and `dist/interactive/figures.css`. See [figures](docs/figures.md) for the API,
embedding, and theming.

### Export paths

| Path                                                 | Content                                | Browser                        |
| ---------------------------------------------------- | -------------------------------------- | ------------------------------ |
| `mcf-npm`                                            | parsing, validation, compiling         | no                             |
| `mcf-npm/model`                                      | types                                  | yes                            |
| `mcf-npm/parser`, `/package`                         | reading packages                       | with shims for `node:` modules |
| `mcf-npm/render`                                     | static HTML of lessons                 | with a shim for `node:path`    |
| `mcf-npm/evaluate`                                   | evaluation of responses                | yes                            |
| `mcf-npm/features`, `/downlevel`                     | features of a package; writing MCF 1.1 | no                             |
| `mcf-npm/interactive`                                | runtime for figures                    | yes                            |
| `mcf-npm/figures.js`, `/figures.mjs`, `/figures.css` | the runtime as single files            | yes                            |

`mcf downlevel COURSE --output DIR` writes an MCF 1.1 package for readers that do
not know the candidate; figures become their fallback text.

## Static reader behavior

Directory and `--single-file` output preserve the same lesson/activity order and
learner-facing authored content. Standalone output embeds referenced local
binary assets as data URLs. Raw HTML is sanitized; source scripts and active URI
schemes are not executed.

Automatic question types are interactive. Manual and ungraded responses are
saved without invented correctness. Assignment submission declarations are
rendered, but the static reader clearly states that it cannot upload files or
URLs. Remote media requires network access at viewing time.

The reader’s progress store is local implementation state, not MCF source.

## Development

```bash
npm run format:check
npm run lint
npx tsc --noEmit
npm test
npm run compile:examples
npm run test:browser    # reader and figures, in Chromium
npm run test:figures    # figures only
npm pack --dry-run
```

Tests use a copy of the specification's conformance material in
`test/vendor/mcf-spec` (`scripts/sync-spec.mjs` renews it). `MCF_SPEC_ROOT` names
another checkout.

For agents and new contributors: [AGENTS.md](AGENTS.md) and
[docs/HANDOFF.md](docs/HANDOFF.md). See [architecture](docs/architecture.md), [authoring](docs/authoring.md),
[API and CLI migration](docs/migration-1.1.md), and
[conformance status](docs/conformance.md).
