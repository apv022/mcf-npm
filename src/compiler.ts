import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import type { Course, Lesson } from './model.js';
import { parseCourse } from './package.js';
import type { ParseOptions } from './package.js';
export {
  capabilities,
  parseCourse,
  parsePackage,
  parsePackageSet,
  validateCapabilityDeclaration,
  validatePackage,
} from './package.js';
export type {
  CapabilityDeclaration,
  PackageSetOptions,
  ParseOptions,
  ValidationResult,
} from './package.js';
import { escape, lessonBody, page } from './render.js';
import { isRemoteReference, markdownReferences } from './references.js';

const require = createRequire(import.meta.url);
const readerRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../reader');
const katexRoot = path.join(path.dirname(require.resolve('katex/package.json')), 'dist');

async function write(file: string, content: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}
async function atomicWrite(file: string, content: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    await fs.writeFile(temporary, content);
    await fs.rename(temporary, file);
  } catch (error) {
    await fs.rm(temporary, { force: true });
    throw error;
  }
}
async function copyDir(source: string, target: string) {
  try {
    await fs.cp(source, target, { recursive: true, force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
async function copyReferencedFiles(course: Course, target: string): Promise<void> {
  if (course.cover && !/^https?:/i.test(course.cover)) {
    const source = path.resolve(course.root, course.cover);
    await fs.mkdir(path.dirname(path.join(target, course.cover)), { recursive: true });
    await fs.copyFile(source, path.join(target, course.cover));
  }
  for (const lesson of course.chapters.flatMap((chapter) => chapter.lessons)) {
    const fields = lesson.activities.flatMap((activity) => [
      activity.content,
      ...activity.questions.flatMap((question) => [
        question.prompt,
        question.hint ?? '',
        question.explanation ?? '',
        ...(question.options ?? []).map((option) => option.text),
      ]),
    ]);
    for (const content of fields) {
      for (const { href: reference } of markdownReferences(content)) {
        if (isRemoteReference(reference)) continue;
        const declared = reference.startsWith('asset:')
          ? course.assets?.find((asset) => asset.id === reference.slice(6))?.source
          : undefined;
        if (reference.startsWith('asset:') && !declared) continue;
        const source = declared
          ? path.join(course.root, declared)
          : path.resolve(path.dirname(path.join(course.root, lesson.source)), reference);
        const relative = path.relative(course.root, source);
        if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
          await fs.mkdir(path.dirname(path.join(target, relative)), { recursive: true });
          await fs.copyFile(source, path.join(target, relative));
        }
      }
    }
  }
}
async function canonicalPath(value: string): Promise<string> {
  const absolute = path.resolve(value);
  let cursor = absolute;
  const suffix: string[] = [];
  while (true) {
    try {
      return path.join(await fs.realpath(cursor), ...suffix.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = path.dirname(cursor);
      if (parent === cursor) return absolute;
      suffix.push(path.basename(cursor));
      cursor = parent;
    }
  }
}
function contains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return !relative || (!relative.startsWith('..') && !path.isAbsolute(relative));
}
async function assertSafeLibraryOutput(source: string, output: string, id: string): Promise<void> {
  const [realSource, realOutput, target, staging] = await Promise.all([
    canonicalPath(source),
    canonicalPath(output),
    canonicalPath(path.join(output, id)),
    canonicalPath(path.join(output, `.${id}.tmp-${process.pid}`)),
  ]);
  if (
    contains(realSource, target) ||
    contains(target, realSource) ||
    contains(realSource, realOutput) ||
    contains(realSource, staging)
  )
    throw new Error(
      'Library output overlaps the source course package. Choose an output directory outside the source package.',
    );
}
async function assertSafeStandaloneOutput(source: string, output: string): Promise<void> {
  if (contains(await canonicalPath(source), await canonicalPath(output)))
    throw new Error('Standalone output must not be inside the source course package.');
}
function data(course: Course) {
  const lessons = uniqueLessons(course);
  const packageMetadata: Record<string, unknown> = { ...course };
  for (const key of ['root', 'diagnostics', 'sourceType', 'chapters', 'sourceKind'])
    delete packageMetadata[key];
  return {
    ...packageMetadata,
    kind: course.sourceKind ?? course.kind,
    chapters: course.chapters.map((c) => ({
      ...c,
      source: undefined,
      lessons: c.lessons.map((l) => ({
        ...l,
        source: undefined,
        activities: l.activities,
      })),
    })),
    lessons: lessons.map((l) => ({
      ...l,
      source: undefined,
      activities: l.activities,
    })),
  };
}
function kindLabel(course: Course): 'course' | 'module' | 'lesson' {
  return course.sourceKind ?? 'course';
}
function uniqueLessons(course: Course): Lesson[] {
  return course.chapters.flatMap((chapter) => chapter.lessons);
}
function sidebar(course: Course, current?: string): string {
  const prefix = current ? '' : 'lessons/';
  return `<aside class="sidebar">
  <a href="../index.html">← Learning library</a>
  <h1>${escape(course.title)}</h1>
  <div class="progress"><i data-progress-bar style="width:0"></i></div>
  <b data-progress>0%</b>
  <nav>
${course.chapters
  .map(
    (chapter) => `    <div>
      <div class="chapter-label">${escape(chapter.title)}</div>
${chapter.lessons
  .map(
    (lesson) =>
      `      <a class="lesson-link ${lesson.id === current ? 'current' : ''}" data-lesson-id="${escape(lesson.id)}" href="${prefix}${encodeURIComponent(lesson.id)}.html">${escape(lesson.title)}</a>`,
  )
  .join('\n')}
    </div>`,
  )
  .join('\n')}
  </nav>
</aside>`;
}
function lessonPage(course: Course, lesson: Lesson, index: number, all: Lesson[]): string {
  const prev = all[index - 1],
    next = all[index + 1];
  const body = `<div class="course-shell">
${sidebar(course, lesson.id)}
<main class="main">
  <div class="lesson">
    <header class="lesson-header">
      <span class="eyebrow">Lesson ${index + 1} of ${all.length}</span>
      <h1>${escape(lesson.title)}</h1>
      ${lesson.description ? `<p>${escape(lesson.description)}</p>` : ''}
    </header>
${lessonBody(lesson, course)}
    <div class="badge hidden">
      <div class="badge-mark">✓</div>
      <h2>${kindLabel(course)[0].toUpperCase() + kindLabel(course).slice(1)} complete</h2>
      <p>${escape(course.title)}</p>
      <p>Completed <span data-completion-date></span></p>
    </div>
    <nav class="lesson-nav">
      ${prev ? `<a class="button" href="${encodeURIComponent(prev.id)}.html">← ${escape(prev.title)}</a>` : '<span></span>'}
      ${next ? `<a class="button" href="${encodeURIComponent(next.id)}.html">${escape(next.title)} →</a>` : `<a class="button" href="../index.html">${kindLabel(course)[0].toUpperCase() + kindLabel(course).slice(1)} overview</a>`}
    </nav>
  </div>
</main>
</div>
<script>
window.MCF_COURSE = ${JSON.stringify(data(course), null, 2).replace(/</g, '\\u003c')};
</script>`;
  return page(
    `${lesson.title} · ${course.title}`,
    course.language,
    body,
    '../styles.css',
    '../player.js',
    '../katex/katex.min.css',
  ).replace('<body>', `<body data-lesson="${lesson.id}">`);
}
async function updateLibrary(output: string, course: Course) {
  const file = path.join(output, 'courses.json');
  let list: Record<string, unknown>[] = [];
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!Array.isArray(parsed)) throw new Error('Catalog root must be a JSON array.');
    list = parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new Error(
        `Cannot update library because ${file} is malformed. Repair it explicitly: ${(error as Error).message}`,
      );
  }
  const entry = {
    id: course.id,
    title: course.title,
    description: course.description,
    authors: course.authors,
    version: course.version,
    cover: course.cover,
    kind: kindLabel(course),
    lessons: uniqueLessons(course).map((lesson) => lesson.id),
  };
  list = [...list.filter((x) => x.id !== course.id), entry].sort((a, b) =>
    String(a.title).localeCompare(String(b.title)),
  );
  await write(file, JSON.stringify(list, null, 2) + '\n');
  const libraryRuntime = await fs.readFile(path.join(readerRoot, 'library.js'), 'utf8');
  await write(
    path.join(output, 'library.js'),
    `window.MCF_LIBRARY = ${JSON.stringify(list, null, 2).replace(/</g, '\\u003c')};\n${libraryRuntime}`,
  );
  const html = `<main class="library">
  <header>
    <span class="eyebrow">Local-first learning</span>
    <h1>Learning library</h1>
    <p>Your compiled MCF packages, available offline.</p>
  </header>
  <section id="courses" class="course-grid"></section>
</main>`;
  await write(
    path.join(output, 'index.html'),
    page('MCF Learning Library', 'en', html, 'styles.css', 'library.js'),
  );
  await write(path.join(output, 'styles.css'), await readerStyles());
}
async function readerStyles(): Promise<string> {
  const directory = path.join(readerRoot, 'styles');
  const files = (await fs.readdir(directory)).filter((file) => file.endsWith('.css')).sort();
  return (
    await Promise.all(files.map((file) => fs.readFile(path.join(directory, file), 'utf8')))
  ).join('\n');
}

function mimeType(file: string): string {
  const extension = path.extname(file).toLowerCase();
  return (
    {
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.mp3': 'audio/mpeg',
      '.wav': 'audio/wav',
      '.ogg': 'audio/ogg',
      '.mp4': 'video/mp4',
      '.webm': 'video/webm',
      '.woff': 'font/woff',
      '.woff2': 'font/woff2',
      '.ttf': 'font/ttf',
      '.txt': 'text/plain',
      '.md': 'text/markdown',
      '.json': 'application/json',
      '.csv': 'text/csv',
      '.pdf': 'application/pdf',
      '.html': 'text/html',
    }[extension] ?? 'application/octet-stream'
  );
}
async function dataUrl(file: string): Promise<string> {
  return `data:${mimeType(file)};base64,${(await fs.readFile(file)).toString('base64')}`;
}
async function standaloneAssets(course: Course): Promise<Map<string, string>> {
  const assets = new Map<string, string>();
  const referenced = new Set<string>();
  if (course.cover && !isRemoteReference(course.cover)) referenced.add(course.cover);
  for (const lesson of course.chapters.flatMap((chapter) => chapter.lessons)) {
    const fields = lesson.activities.flatMap((activity) => [
      activity.content,
      ...activity.questions.flatMap((question) => [
        question.prompt,
        question.hint ?? '',
        question.explanation ?? '',
        ...(question.options ?? []).map((option) => option.text),
      ]),
    ]);
    for (const field of fields)
      for (const { href } of markdownReferences(field)) {
        if (isRemoteReference(href)) continue;
        const declared = href.startsWith('asset:')
          ? course.assets?.find((asset) => asset.id === href.slice(6))?.source
          : undefined;
        if (href.startsWith('asset:') && !declared) continue;
        const absolute = declared
          ? path.join(course.root, declared)
          : path.resolve(path.dirname(path.join(course.root, lesson.source)), href);
        referenced.add(path.relative(course.root, absolute).split(path.sep).join('/'));
      }
  }
  for (const relative of referenced) {
    const file = path.join(course.root, relative);
    assets.set(relative, await dataUrl(file));
  }
  return assets;
}
async function inlineStandalone(
  html: string,
  course: Course,
  styles: string,
  katexStyles: string,
): Promise<string> {
  // KaTeX ships WOFF2 followed by large WOFF/TTF fallbacks. Embedding every
  // fallback creates multi-megabyte data URLs that Chromium rejects while
  // parsing CSS even though it ultimately selects WOFF2. Standalone output
  // targets modern browsers, so retain the compact WOFF2 source only.
  katexStyles = katexStyles.replace(
    /,url\(fonts\/[^)]*\.woff\) format\("woff"\),url\(fonts\/[^)]*\.ttf\) format\("truetype"\)/g,
    '',
  );
  const katexFonts = new Map<string, string>();
  for (const file of (await fs.readdir(path.join(katexRoot, 'fonts'))).filter((name) =>
    name.endsWith('.woff2'),
  )) {
    katexFonts.set(`fonts/${file}`, await dataUrl(path.join(katexRoot, 'fonts', file)));
  }
  for (const [relative, url] of katexFonts) katexStyles = katexStyles.split(relative).join(url);
  const player = await fs.readFile(path.join(readerRoot, 'player.js'), 'utf8');
  return html
    .replace(/<link rel="stylesheet" href="[^"]+">\s*/g, '')
    .replace(/<script src="[^"]+"><\/script>\s*/g, '')
    .replace('</head>', `<style>${styles}</style><style>${katexStyles}</style></head>`)
    .replace('</body>', `<script>${player}</script></body>`);
}

function standaloneSidebar(course: Course): string {
  return `<aside class="sidebar"><h1>${escape(course.title)}</h1>
  <div class="progress"><i data-progress-bar style="width:0"></i></div><b data-progress>0%</b><nav>
${course.chapters
  .map(
    (chapter) => `<div><div class="chapter-label">${escape(chapter.title)}</div>
${chapter.lessons.map((lesson) => `<a class="lesson-link" data-lesson-id="${escape(lesson.id)}" href="#lesson-${encodeURIComponent(lesson.id)}">${escape(lesson.title)}</a>`).join('\n')}</div>`,
  )
  .join('\n')}
  </nav></aside>`;
}

export async function compileSingleFile(
  input: string,
  output: string,
  options: ParseOptions = {},
): Promise<{ course: Course; file: string }> {
  const course = await parseCourse(input, options);
  const file = path.resolve(output);
  await assertSafeStandaloneOutput(course.root, file);
  const lessons = uniqueLessons(course);
  const assets = await standaloneAssets(course);
  const resolveAsset = (relative: string) => assets.get(relative);
  const sections = lessons
    .map(
      (
        lesson,
        index,
      ) => `<section class="standalone-lesson" id="lesson-${encodeURIComponent(lesson.id)}" data-lesson="${escape(lesson.id)}">
    <header class="lesson-header"><span class="eyebrow">Lesson ${index + 1} of ${lessons.length}</span><h1>${escape(lesson.title)}</h1>${lesson.description ? `<p>${escape(lesson.description)}</p>` : ''}</header>
${lessonBody(lesson, course, resolveAsset)}
  </section>`,
    )
    .join('\n');
  const body = `<style>.standalone-lesson{display:none}.standalone-lesson.active{display:block}</style><div class="course-shell standalone"><div>${standaloneSidebar(course)}</div><main class="main"><div class="lesson"><section class="standalone-overview"><h1>${escape(course.title)}</h1><p>${escape(course.description ?? '')}</p><p>${escape((course.authors ?? []).join(', '))}</p></section>${sections}<div class="badge hidden"><div class="badge-mark">✓</div><h2>${kindLabel(course)[0].toUpperCase() + kindLabel(course).slice(1)} complete</h2><p>${escape(course.title)}</p><p>Completed <span data-completion-date></span></p></div></div></main></div>
<script>window.MCF_COURSE = ${JSON.stringify(data(course), null, 2).replace(/</g, '\\u003c')};</script>`;
  const styles = await readerStyles();
  const katexStyles = await fs.readFile(path.join(katexRoot, 'katex.min.css'), 'utf8');
  const html = page(
    course.title,
    course.language,
    body,
    'styles.css',
    'player.js',
    'katex/katex.min.css',
  ).replace('<body>', '<body data-standalone="true">');
  await atomicWrite(file, await inlineStandalone(html, course, styles, katexStyles));
  return { course, file };
}
export async function compile(
  input: string,
  output = 'courses',
  options: ParseOptions = {},
): Promise<{ course: Course; directory: string }> {
  const course = await parseCourse(input, options);
  const root = path.resolve(output),
    target = path.join(root, course.id),
    staging = path.join(root, `.${course.id}.tmp-${process.pid}`);
  await assertSafeLibraryOutput(course.root, root, course.id);
  await fs.rm(staging, { recursive: true, force: true });
  await fs.mkdir(path.join(staging, 'lessons'), { recursive: true });
  const courseData = data(course);
  await write(path.join(staging, 'course.json'), JSON.stringify(courseData, null, 2) + '\n');
  await write(path.join(staging, 'styles.css'), await readerStyles());
  await fs.copyFile(path.join(readerRoot, 'player.js'), path.join(staging, 'player.js'));
  await fs.mkdir(path.join(staging, 'katex'), { recursive: true });
  await fs.copyFile(
    path.join(katexRoot, 'katex.min.css'),
    path.join(staging, 'katex', 'katex.min.css'),
  );
  await copyDir(path.join(katexRoot, 'fonts'), path.join(staging, 'katex', 'fonts'));
  await copyDir(path.join(course.root, 'assets'), path.join(staging, 'assets'));
  await copyReferencedFiles(course, staging);
  const all = uniqueLessons(course);
  for (const [i, lesson] of all.entries())
    await write(
      path.join(staging, 'lessons', `${lesson.id}.html`),
      lessonPage(course, lesson, i, all),
    );
  const overview = `<div class="course-shell">
${sidebar(course)}
<main class="main">
  <div class="lesson">
    <h1>${escape(course.title)}</h1>
    <p>${escape(course.description ?? '')}</p>
    <p>${escape((course.authors ?? []).join(', '))}</p>
    <div class="progress"><i data-progress-bar></i></div>
    <b data-progress>0%</b>
    <p><a class="button" href="lessons/${encodeURIComponent(all[0].id)}.html">Start ${kindLabel(course)}</a></p>
    <div class="progress-actions">
      <button data-export>Export progress</button>
      <label class="button">Import progress<input data-import type="file" accept="application/json" hidden></label>
    </div>
    <div class="badge hidden">
      <div class="badge-mark">✓</div>
      <h2>${kindLabel(course)[0].toUpperCase() + kindLabel(course).slice(1)} complete</h2>
      <p>${escape(course.title)}</p>
      <p>Completed <span data-completion-date></span></p>
    </div>
  </div>
</main>
</div>
<script>
window.MCF_COURSE = ${JSON.stringify(courseData, null, 2).replace(/</g, '\\u003c')};
</script>`;
  await write(
    path.join(staging, 'index.html'),
    page(course.title, course.language, overview, 'styles.css', 'player.js', 'katex/katex.min.css'),
  );
  await fs.rm(target, { recursive: true, force: true });
  await fs.rename(staging, target);
  await updateLibrary(root, course);
  return { course, directory: target };
}
