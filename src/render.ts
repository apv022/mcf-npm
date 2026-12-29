import path from 'node:path';
import { marked, Renderer } from 'marked';
import sanitizeHtml from 'sanitize-html';
import katex from 'katex';
import { escape } from './html.js';
import { protectMath } from './math.js';
import type { Course, Lesson, Question } from './model.js';
import { decodeReferences, localTarget } from './references.js';
import { figureAnchor, figureHtml, RUNTIME_TYPES, stepsHtml } from './render12.js';

export { escape };
function safeUrl(url: string): string {
  return /^(?:https?:|mailto:|data:|#|\.\.\/)/i.test(url) ? url : '#';
}
export type AssetUrlResolver = (relative: string) => string | undefined;
function localUrl(
  source: string,
  lesson: Lesson,
  course: Course,
  resolveAsset?: AssetUrlResolver,
): string {
  if (/^(?:https?:|youtube:)/i.test(source)) return source;
  let packageRelative = false;
  if (source.startsWith('asset:')) {
    const asset = course.assets?.find((item) => item.id === source.slice(6));
    if (!asset) return '#';
    source = asset.source;
    packageRelative = true;
  }
  const suffix = packageRelative ? '' : (/[?#].*$/s.exec(source)?.[0] ?? '');
  const absolute = packageRelative
    ? path.join(course.root, source)
    : path.resolve(path.dirname(path.join(course.root, lesson.source)), localTarget(source));
  const relative = path.relative(course.root, absolute).split(path.sep).join('/');
  if (!relative || relative.startsWith('..')) return '#';
  return (
    resolveAsset?.(relative) ??
    `../${relative.split('/').map(encodeURIComponent).join('/')}${suffix}`
  );
}
export function youtubeVideoId(source: string): string | undefined {
  if (/^youtube:[A-Za-z0-9_-]+$/.test(source)) return source.slice(8);
  try {
    const url = new URL(source);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') return url.pathname.split('/').filter(Boolean)[0];
    if (['youtube.com', 'm.youtube.com', 'youtube-nocookie.com'].includes(host)) {
      if (url.pathname === '/watch') return url.searchParams.get('v') ?? undefined;
      const match = url.pathname.match(/^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]+)/);
      return match?.[1];
    }
  } catch {
    return undefined;
  }
  return undefined;
}
const TEXT_FIELDS: Record<string, string[]> = {
  code: ['text'],
  codespan: ['text'],
  image: ['text', 'href', 'title'],
  link: ['href', 'title'],
};
export function rich(
  source: string,
  lesson: Lesson,
  course: Course,
  resolveAsset?: AssetUrlResolver,
): string {
  const input = source.replace(
    /@\[(audio|video)\]\((\S+)(?:\s+"([^"]*)")?\)/g,
    (_all, kind: string, ref: string, label: string) => {
      const youtubeId = kind === 'video' ? youtubeVideoId(ref) : undefined;
      if (youtubeId) {
        return `<div class="remote-media"><iframe src="https://www.youtube-nocookie.com/embed/${escape(youtubeId)}" title="${escape(label || 'Remote video')}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe><a class="remote-video-fallback" href="https://www.youtube.com/watch?v=${escape(youtubeId)}" target="_blank" rel="noopener noreferrer"><img src="https://i.ytimg.com/vi/${escape(youtubeId)}/hqdefault.jpg" alt=""><span>Open ${escape(label || 'video')} on YouTube</span></a><small>Remote media — internet required. YouTube embeds require an HTTP server; direct-file readers can use the link above.</small></div>`;
      }
      const url = safeUrl(localUrl(ref, lesson, course, resolveAsset));
      return `<figure><${kind} controls preload="metadata" src="${escape(url)}"></${kind}>${label ? `<figcaption>${escape(label)}</figcaption>` : ''}${/^https?:/i.test(ref) ? '<small>Remote media — internet required</small>' : ''}</figure>`;
    },
  );
  const math = protectMath(input, course.mcf !== '1.0' && course.mcf !== '1.1');
  const renderer = new Renderer();
  renderer.image = ({ href, title, text }) =>
    `<img src="${escape(safeUrl(localUrl(decodeReferences(href), lesson, course, resolveAsset)))}" alt="${escape(text)}"${title ? ` title="${escape(title)}"` : ''}>`;
  renderer.link = ({ href: written, title, tokens }) => {
    const href = decodeReferences(written);
    const url = /^(?:https?:|mailto:|#)/i.test(href)
      ? href
      : safeUrl(localUrl(href, lesson, course, resolveAsset));
    // Opened as a page, a packaged SVG or HTML file could run scripts beside the course.
    const active = !/^[a-z]+:|^#/i.test(href) || href.startsWith('asset:');
    const save = active && /\.(?:svgz?|x?html?|xml)(?:[?#]|$)/i.test(url) ? ' download' : '';
    return `<a href="${escape(url)}"${save}${title ? ` title="${escape(title)}"` : ''}>${renderer.parser.parseInline(tokens)}</a>`;
  };
  const tokens = marked.lexer(math.source, { async: false, gfm: true });
  // A dollar sign in code or in an attribute is text.
  marked.walkTokens(tokens, (token) => {
    const fields = TEXT_FIELDS[token.type] ?? [];
    for (const field of fields) {
      const values = token as unknown as Record<string, unknown>;
      if (typeof values[field] === 'string') values[field] = math.unprotect(values[field]);
    }
  });
  const sanitized = sanitizeHtml(marked.parser(tokens, { renderer, gfm: true }), {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat([
      'img',
      'audio',
      'video',
      'source',
      'iframe',
      'figure',
      'figcaption',
      'small',
      'span',
      'div',
      'table',
      'thead',
      'tbody',
      'tr',
      'th',
      'td',
    ]),
    allowedAttributes: {
      ...sanitizeHtml.defaults.allowedAttributes,
      img: ['src', 'alt', 'title', 'loading'],
      audio: ['src', 'controls', 'preload'],
      video: ['src', 'controls', 'preload'],
      iframe: ['src', 'title', 'loading', 'referrerpolicy', 'allow', 'allowfullscreen'],
      a: ['href', 'target', 'rel', 'class', 'download'],
      code: ['class'],
      span: ['class', 'aria-hidden'],
      div: [
        'class',
        'data-mcf-question',
        'data-mcf-question-ref',
        'data-mcf-figure',
        'data-mcf-steps',
      ],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    // Standalone compilation injects trusted compiler-produced data URLs only
    // into passive local media elements. Authored data: links and raw HTML
    // remain blocked by the global scheme list.
    allowedSchemesByTag: {
      img: ['http', 'https', 'data'],
      audio: ['http', 'https', 'data'],
      video: ['http', 'https', 'data'],
      source: ['http', 'https', 'data'],
    },
    allowProtocolRelative: false,
  });
  return math.replace(sanitized, ({ source: tex, displayMode }) =>
    katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      // No links, files, or HTML attributes from a formula, and at most 1,000 expansions.
      trust: false,
      maxExpand: 1000,
      output: 'htmlAndMathml',
    }),
  );
}
function questionHtml(
  question: Question,
  lesson: Lesson,
  course: Course,
  assessment: boolean,
  resolveAsset?: AssetUrlResolver,
): string {
  const name = `${lesson.id}-${question.id}`;
  let control = '';
  if (question.type === 'multiple_choice' || question.type === 'multiple_select')
    control = (question.options ?? [])
      .map(
        (o) =>
          `<label class="option"><input type="${question.type === 'multiple_select' ? 'checkbox' : 'radio'}" name="${escape(name)}" value="${escape(o.id)}"> <span>${rich(o.text, lesson, course, resolveAsset)}</span>${o.feedback ? `<small class="response-feedback hidden" data-option-feedback="${escape(o.id)}">${rich(o.feedback, lesson, course, resolveAsset)}</small>` : ''}</label>`,
      )
      .join('\n');
  else if (question.type === 'true_false')
    control = ['true', 'false']
      .map(
        (v) =>
          `<label class="option"><input type="radio" name="${escape(name)}" value="${v}"> ${v === 'true' ? 'True' : 'False'}</label>`,
      )
      .join('\n');
  else if (question.type === 'essay' || question.type === 'open_response')
    control = `<textarea rows="7" aria-label="${question.type === 'essay' ? 'Essay' : 'Open'} response"></textarea>`;
  else if (question.type === 'matching')
    control = (question.premises ?? [])
      .map(
        (premise) =>
          `<label class="matching-item"><span>${rich(premise.text, lesson, course, resolveAsset)}</span><select data-premise="${escape(premise.id)}" aria-label="Match ${escape(premise.text)}"><option value="">Choose…</option>${(question.responses ?? []).map((response) => `<option value="${escape(response.id)}">${escape(response.text)}</option>`).join('')}</select></label>`,
      )
      .join('\n');
  else if (question.type === 'ordering')
    control = `<ol class="ordering-list" aria-label="Items to order">${(question.items ?? [])
      .map(
        (item) =>
          `<li class="ordering-item" data-ordering-item="${escape(item.id)}"><span>${rich(item.text, lesson, course, resolveAsset)}</span><span class="ordering-actions"><button type="button" data-move="up" aria-label="Move ${escape(item.text)} up">Move up</button><button type="button" data-move="down" aria-label="Move ${escape(item.text)} down">Move down</button></span></li>`,
      )
      .join('\n')}</ol>`;
  else if (RUNTIME_TYPES.has(question.type))
    // Section 33.2, rule 4: the runtime puts the input here.
    control =
      '<p class="mcf-static-note">This question can be answered only where scripts run.</p>';
  else
    control = `<div class="text-with-unit"><input class="text-response" type="text" ${question.type === 'numeric' ? 'inputmode="decimal" autocomplete="off"' : ''} aria-label="Response">${question.unit ? `<span class="unit">${escape(question.unit)}</span>` : ''}</div>`;
  // Shown by the reader when the response calls for it (Section 15).
  const authored = [
    ...(question.responses ?? []).map((item) => [`response:${item.id}`, item.feedback]),
    ...(question.feedback_cases ?? []).map((item, index) => [`case:${index}`, item.feedback]),
    ...(question.checks ?? []).map((item, index) => [`check:${index}`, item.feedback]),
  ]
    .filter(([, text]) => text)
    .map(
      ([key, text]) =>
        `<div class="response-feedback hidden" data-feedback="${escape(key)}">${rich(text!, lesson, course, resolveAsset)}</div>`,
    )
    .join('');
  const rubric =
    question.rubric &&
    ((lesson.rubrics ?? []).find((item) => item.id === question.rubric) ??
      (course.rubrics ?? []).find((item) => item.id === question.rubric));
  return `<section class="question" data-id="${escape(question.id)}" data-type="${escape(question.type)}">
  <div class="prompt">${rich(question.prompt, lesson, course, resolveAsset)}</div>
  ${question.figure ? `<p class="question-figure"><a href="#${escape(figureAnchor(lesson, question.figure))}">See the figure</a></p>` : ''}
  <div class="responses">${control}</div>
  <div class="question-actions">${question.hint ? '<button class="hint-button" type="button">Hint</button>' : ''}${assessment ? '' : `<button class="check-button" type="button">${question.evaluation === 'manual' || question.evaluation === 'ungraded' ? 'Submit response' : question.evaluation === 'completion' || question.type === 'essay' || question.type === 'open_response' ? 'Check completion' : 'Check answer'}</button>`}</div>
  ${question.hint ? `<div class="hint hidden">${rich(question.hint, lesson, course, resolveAsset)}</div>` : ''}
  <div class="feedback" aria-live="polite"></div>
  ${authored ? `<div class="authored-feedback" aria-live="polite">${authored}</div>` : ''}
  ${
    question.explanation || question.solution
      ? `<div class="explanation hidden">${question.solution ? `<p>Solution:</p><pre><code>${escape(question.solution)}</code></pre>` : ''}${question.explanation ? rich(question.explanation, lesson, course, resolveAsset) : ''}</div>`
      : ''
  }
  ${question.evaluation === 'manual' ? '<p class="evaluation-fallback">This response requires manual evaluation. The static reader saves the response but does not assign correctness.</p>' : ''}
  ${question.evaluation === 'ungraded' ? '<p class="evaluation-fallback">This ungraded response is saved without correctness evaluation.</p>' : ''}
  ${rubric ? rubricHtml(rubric, lesson, course, resolveAsset) : ''}
</section>`;
}
function rubricHtml(
  rubric: NonNullable<Course['rubrics']>[number],
  lesson: Lesson,
  course: Course,
  resolveAsset?: AssetUrlResolver,
): string {
  return `<section class="rubric" aria-labelledby="rubric-${escape(rubric.id)}"><h3 id="rubric-${escape(rubric.id)}">${escape(rubric.title)}</h3>${rubric.description ? rich(rubric.description, lesson, course, resolveAsset) : ''}<table><thead><tr><th>Criterion</th><th>Levels</th></tr></thead><tbody>${rubric.criteria
    .map(
      (criterion) =>
        `<tr><th scope="row">${rich(criterion.description, lesson, course, resolveAsset)}</th><td><ul>${criterion.levels.map((level) => `<li>${rich(level.description, lesson, course, resolveAsset)} — ${escape(level.points)} points</li>`).join('')}</ul></td></tr>`,
    )
    .join(
      '',
    )}</tbody></table><p>Review against this rubric is required; the static reader does not grade it.</p></section>`;
}
function assignmentHtml(
  activity: Course['chapters'][number]['lessons'][number]['activities'][number],
  lesson: Lesson,
  course: Course,
): string {
  const submission = activity.submission;
  if (!submission) return '';
  const rubric =
    activity.rubric &&
    ((lesson.rubrics ?? []).find((item) => item.id === activity.rubric) ??
      (course.rubrics ?? []).find((item) => item.id === activity.rubric));
  const modeControls = submission.modes
    .map((mode) =>
      mode === 'text'
        ? '<label>Text response<textarea rows="6" data-assignment-text></textarea></label>'
        : mode === 'url'
          ? '<label>URL response<input type="url" data-assignment-url></label>'
          : `<label>Choose local file metadata<input type="file" data-assignment-files ${submission.maximum_files !== 1 ? 'multiple' : ''}${submission.accepted_media_types?.length ? ` accept="${escape(submission.accepted_media_types.join(','))}"` : ''}></label>`,
    )
    .join('');
  return `<section class="assignment-ui"><h3>Submission requirements</h3><dl><dt>Modes</dt><dd>${submission.modes.map(escape).join(', ')}</dd>${submission.minimum_files !== undefined ? `<dt>Minimum files</dt><dd>${submission.minimum_files}</dd>` : ''}${submission.maximum_files !== undefined ? `<dt>Maximum files</dt><dd>${submission.maximum_files}</dd>` : ''}${submission.accepted_media_types?.length ? `<dt>Accepted media types</dt><dd>${submission.accepted_media_types.map(escape).join(', ')}</dd>` : ''}${submission.maximum_file_size !== undefined ? `<dt>Maximum file size</dt><dd>${submission.maximum_file_size.toLocaleString('en')} bytes</dd>` : ''}<dt>Evaluation</dt><dd>${escape(activity.evaluation ?? 'manual')}</dd></dl>${modeControls}<button type="button" class="assignment-submit">Submit locally</button><p class="assignment-result" aria-live="polite"></p><p>Text and URL responses can be stored in this browser. File names remain available only for this browser session. Persistent upload and instructor delivery require a host platform.</p>${rubric ? rubricHtml(rubric, lesson, course) : ''}</section>`;
}
export function lessonBody(
  lesson: Lesson,
  course: Course,
  resolveAsset?: AssetUrlResolver,
): string {
  return lesson.activities
    .map((activity) => {
      // An HTML block ends at a blank line, so text next to a placeholder needs one.
      let body = rich(
        activity.content.replace(
          /^<div data-mcf-(?:question|question-ref|figure|steps)="[^"]*"><\/div>$/gm,
          '\n$&\n',
        ),
        lesson,
        course,
        resolveAsset,
      );
      const insert = (name: string, id: string, html: string) => {
        body = body.replace(`<div data-mcf-${name}="${id}"></div>`, () => html);
      };
      for (const q of activity.questions) {
        const reference = q.source_reference;
        const html = questionHtml(q, lesson, course, activity.type === 'assessment', resolveAsset);
        if (reference) insert('question-ref', `${reference.bank}:${reference.question}`, html);
        else insert('question', q.id, html);
      }
      for (const block of activity.blocks ?? [])
        if (block.kind === 'figure')
          insert('figure', block.figure.id, figureHtml(block.figure, lesson, course, resolveAsset));
        else if (block.kind === 'steps')
          insert(
            'steps',
            block.steps.id,
            stepsHtml(
              block.steps,
              lesson,
              course,
              (check) => questionHtml(check, lesson, course, false, resolveAsset),
              resolveAsset,
            ),
          );
      const typeLabel =
        activity.type === 'notes' ? '' : `<span class="eyebrow">${escape(activity.type)}</span>`;
      return `<section class="activity" data-activity="${escape(activity.id)}" data-type="${activity.type}">
  <header>${typeLabel}<h2>${escape(activity.title ?? activity.id)}</h2></header>
  <div class="questions">${body}</div>
  ${activity.type === 'notes' ? '<button class="notes-complete" type="button">Mark notes complete</button>' : ''}
  ${activity.type === 'assessment' ? '<button class="assessment-submit" type="button">Submit assessment</button><p class="assessment-result" aria-live="polite"></p>' : ''}
  ${activity.type === 'assignment' ? assignmentHtml(activity, lesson, course) : ''}
</section>`;
    })
    .join('\n');
}
export function page(
  title: string,
  language: string,
  body: string,
  css = 'styles.css',
  script?: string,
  extraCss?: string,
): string {
  return `<!doctype html>
<html lang="${escape(language)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escape(title)}</title>
  <link rel="stylesheet" href="${css}">
  ${extraCss ? `<link rel="stylesheet" href="${extraCss}">` : ''}
</head>
<body>
${body}
${script ? `<script src="${script}"></script>` : ''}
</body>
</html>
`;
}
