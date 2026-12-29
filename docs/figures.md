# Interactive figures

`src/interactive` shows what the 1.2-rc.1 candidate of MCF adds to a lesson: figures, worked
examples (`steps`), and the inputs of the question types `expression`, `matrix`, `manipulative`,
`observation`, and `code`. It is plain TypeScript and DOM. It loads nothing, uses no `eval`, writes no
`style` attribute into markup, and stores nothing.

| File                                                | Size   | Gzip  |
| --------------------------------------------------- | ------ | ----- |
| `figures.js` (classic script, defines `MCFFigures`) | 136 kB | 51 kB |
| `figures.mjs` (the same as a module)                | 135 kB | 51 kB |
| `figures.css`                                       | 24 kB  | 5 kB  |

`npm run build` writes them to `dist/interactive` and prints the sizes.

## Embedding

```html
<link rel="stylesheet" href="figures.css" />
<div id="figure"><p>Static form: picture, table, or text of the figure.</p></div>
<script src="figures.js"></script>
```

```js
const handle = MCFFigures.mountFigure(document.getElementById('figure'), figure, {
  renderRich: (target, source, inline) => {
    target.innerHTML = renderMarkdownAndTex(source); // sanitized by the host
  },
  resolveAsset: (reference) => urlOf(reference), // a package path or asset:ID
  datasets: { decay: csvText }, // contents of datasets with a `source`
});
```

With a bundler: `import { mountFigure } from 'mcf-npm/interactive'` and
`import 'mcf-npm/figures.css'`. `figure` is a figure block of the parsed package
(`activity.blocks`, `kind: 'figure'`); it must have passed validation.

Mount only in a browser, for example in an effect of React, on an element that the framework does
not render into. Call `destroy()` when the element goes away.

### `mountFigure(element, figure, options)`

Pass the element that holds the static form. It moves into a closed "Printed version" part and comes
back on `destroy()`. If the figure cannot run (a faulty formula, missing data, too much computation),
the static form stays, a line gives the reason, `handle.interactive` is false, and `onFailure(reason,
error)` is called; nothing is thrown. An empty element gets a fallback made from the figure.

| Option                               | Meaning                                                          |
| ------------------------------------ | ---------------------------------------------------------------- |
| `renderRich(target, source, inline)` | Writes Markdown and TeX. Without it the source is shown as text. |
| `resolveAsset(reference)`            | URL of a packaged picture, or a promise of it.                   |
| `datasets`                           | CSV text or rows by dataset name.                                |
| `parameters`                         | Values to start with.                                            |
| `labels`                             | Replaces words of the interface, see `LABELS`.                   |
| `onFailure(reason, error)`           | The static form is shown instead.                                |

| Handle                                     | Meaning                                                                         |
| ------------------------------------------ | ------------------------------------------------------------------------------- |
| `interactive`, `element`                   |                                                                                 |
| `getParameters()`, `setParameters(values)` | Values that are out of range or unknown are ignored.                            |
| `getObservations()`                        | Label, unit, and value of each readout; `null` is undefined.                    |
| `evaluate(expression, 'cursor' or 'end')`  | An expression at the current state.                                             |
| `onChange(listener)`                       | `{ parameters, time, by: 'hand' or 'host' }`; returns a function that stops it. |
| `reset()`, `destroy()`                     |                                                                                 |

### `mountSteps(element, steps, options)`

One step at a time, with "Show all steps". Options: `renderRich`, `renderCheck(target, question)` (the
host shows and evaluates the formative question), `showFigure(id, values)` (usually
`handle.setParameters(values)` and scrolling), `shown`, `headingLevel`, `labels`, `onChange`. The
handle has `getShown()`, `setShown(n)`, `showAll()`, and `destroy()`.

### `mountQuestionInput(element, question, options)`

Only the input; the host evaluates with `evaluateResponse` of `mcf-npm/evaluate`. Options:
`renderRich`, `response`, `labelledBy` (ID of the prompt), `disabled`, `figure` (the handle, for
`manipulative` and `observation`), `labels`, `onChange({ response, valid, message })`. An invalid
response, such as `2*(x +`, must not count as an attempt. The handle has `getState()`,
`setResponse()`, `setDisabled()`, `focus()`, and `destroy()`. Code is never run.

## Content security policy

`script-src 'self'; style-src 'self'` is enough for the runtime. What `renderRich` writes is the
host's: KaTeX needs `style-src-attr 'unsafe-inline'`, or its MathML output.

## Theming

Everything is scoped under `.mcf-ui`. Set these properties on it or on any element around it:

- `--mcf-surface`, `--mcf-panel`: backgrounds of the figure and of its controls
- `--mcf-ink`, `--mcf-ink-soft`, `--mcf-muted`: text and quiet marks
- `--mcf-grid`, `--mcf-rule`, `--mcf-axis`: lines
- `--mcf-accent`, `--mcf-on-accent`, `--mcf-fault`: controls and errors
- `--mcf-series-1` to `--mcf-series-6`: the authored series; keep 3:1 contrast with the surface
- `--mcf-font`, `--mcf-font-code`, `--mcf-font-size`, `--mcf-radius`

Dark colours apply with `prefers-color-scheme: dark`, and always inside `[data-theme='dark']` or
`.dark`. `[data-theme='light']` or `.light` on an ancestor keeps them light. A property that a host
sets is used in both, so set it per theme.

## Behaviour

- Nothing plays by itself. With `prefers-reduced-motion`, play shows a few still states.
- Every control works by keyboard: sliders, points in a drawing (arrow keys), 3D scenes (arrow keys),
  marks with an explanation (Enter, Escape). Targets are 44 px high for touch.
- Series differ by line style, pattern, and marker shape as well as by colour.
- "Values as a table" and "As a list" give the drawn values and graphs as text. Changes are announced
  once, after a pause.
- Drawings take the width of the element and redraw when it changes; 320 px is the least.

## Limits

- Limits on computation are those of Section 35 of the candidate, and `DRAWING_OPERATIONS` for one
  drawing (`limits.ts`). Work outside expressions counts through `Machine.charge`.
- Right-to-left pages were not tested. Labels inside drawings are plain text with sub- and superscripts,
  as the specification says; there is no TeX in drawings.

## How it is built

`expression.ts` compiles expressions to closures. `model.ts` checks a figure and runs its model.
`figure.ts` mounts the parts; each view kind has a file (`plane`, `space`, `flow` with `layout`,
`chrono`, `circuit`, `tabular`). Views build a small tree of nodes that `vdom.ts` writes into the page;
marks whose inputs did not change are reused. `place.ts` measures text and finds free places for
labels. `controls.ts`, `clock.ts`, `steps.ts`, and `inputs.ts` are the controls.
