import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';
import { parseCourse } from '../src/parser.js';
import { rich, youtubeVideoId } from '../src/render.js';

test('renders CommonMark, tables, media, and local/remote references', async () => {
  const course = await parseCourse('examples/showcase'),
    lesson = course.chapters[0].lessons[0],
    html = rich(lesson.activities[0].content, lesson, course);
  for (const token of [
    '<h2>',
    '<strong>',
    '<table>',
    '<pre>',
    '<img',
    '<audio',
    '<video',
    '<iframe',
  ])
    assert.match(html, new RegExp(token));
  assert.match(html, /<img src="\.\.\/assets\/images\/path\.svg"/);
  assert.match(html, /Remote media/);
});
test('renders inline/display math and gracefully preserves malformed math', async () => {
  const course = await parseCourse('examples/showcase'),
    lesson = course.chapters[0].lessons[0];
  assert.match(rich('$x=1$\n\n$$y=2$$', lesson, course), /katex-display/);
  const malformed = rich('$\\notacommand{$', lesson, course);
  assert.match(malformed, /katex-error|notacommand/);
});
test('preserves derivative notation while rendering math through Markdown', async () => {
  const course = await parseCourse('examples/calculus-i'),
    lesson = course.chapters
      .flatMap((chapter) => chapter.lessons)
      .find((item) => item.id.includes('derivative-definition'))!;
  const html = rich("$f'(x)=2x$\n\n$$f'(x)=\\lim_{h\\to0}\\frac{f(x+h)-f(x)}{h}$$", lesson, course);
  assert.match(html, /class="katex"/);
  assert.doesNotMatch(html, /&#39;|katex-error/);
});
test('renders the canonical MCF 1.1 TeX cases without Markdown corruption', async () => {
  const course = await parseCourse('examples/showcase');
  const lesson = course.chapters[0].lessons[0];
  const cases = (
    parseYaml(
      await fs.readFile(path.resolve('../mcf-spec/conformance/rich-content-cases.yaml'), 'utf8'),
    ) as { cases: Array<{ id: string; source: string; field: string; expected: string }> }
  ).cases;
  for (const item of cases) {
    const decoded = parseYaml(item.source)[item.field];
    const html = rich(decoded, lesson, course);
    assert.match(html, /class="katex/);
    assert.equal(decoded, item.expected, item.id);
  }
  const prose = rich(
    'Percent means “out of 100.” Convert by dividing by 100:\n$37\\%=0.37$. A decimal percent such as $0.5\\%$ is $0.005$,\nand $125\\%=1.25$.',
    lesson,
    course,
  );
  assert.match(prose, /Convert by dividing by 100:/);
  assert.match(prose, /and/);
  assert.equal((prose.match(/class="katex"/g) ?? []).length, 4);
});
test('does not repair YAML-decoded TeX and supports valid scalar forms', async () => {
  const course = await parseCourse('examples/showcase');
  const lesson = course.chapters[0].lessons[0];
  const validSingle = parseYaml("explanation: '$12\\times 12 = 144$.'").explanation;
  const validDouble = parseYaml('explanation: "$12\\\\times 12 = 144$."').explanation;
  const display = parseYaml('explanation: |-\n  $$\n  \\sqrt{x^2}=|x|\n  $$').explanation;
  const bad = parseYaml('explanation: "$12\\times 12 = 144$."').explanation;
  assert.equal(validSingle, '$12\\times 12 = 144$.');
  assert.equal(validDouble, '$12\\times 12 = 144$.');
  assert.equal(display, '$$\n\\sqrt{x^2}=|x|\n$$');
  assert.equal(bad, '$12\times 12 = 144$.');
  assert.match(rich(validSingle, lesson, course), /class="katex/);
  assert.match(rich(display, lesson, course), /katex-display/);
  assert.doesNotMatch(rich(bad, lesson, course), /<mo>×<\/mo>/);
});
test('does not replace literal text resembling an internal math placeholder', async () => {
  const course = await parseCourse('examples/showcase'),
    lesson = course.chapters[0].lessons[0],
    literal = 'MCFMATHPLACEHOLDER0END',
    html = rich(`${literal} and $x$`, lesson, course);
  assert.match(html, new RegExp(literal));
  assert.equal(html.match(/class="katex"/g)?.length, 1);
});
test('keeps math-looking code literal while rendering ordinary math', async () => {
  const course = await parseCourse('examples/showcase'),
    lesson = course.chapters[0].lessons[0];
  const html = rich('`$x$`\n\n```js\nconst formula = "$x$";\n```\n\n$x$', lesson, course);
  assert.match(html, /<code>\$x\$<\/code>/);
  assert.match(html, /const formula = "\$x\$"/);
  assert.equal(html.match(/class="katex"/g)?.length, 1);
});
test('renders reference and angle-bracket image destinations structurally', async () => {
  const course = await parseCourse('examples/showcase'),
    lesson = course.chapters[0].lessons[0];
  const html = rich(
    '![Path][asset]\n\n[asset]: ../../../assets/images/path.svg\n\n![Path](<../../../assets/images/path.svg>)',
    lesson,
    course,
  );
  assert.equal(html.match(/src="\.\.\/assets\/images\/path\.svg"/g)?.length, 2);
});
test('sanitizes scripts, event handlers, and unsafe protocols', async () => {
  const course = await parseCourse('examples/showcase'),
    lesson = course.chapters[0].lessons[0],
    html = rich(
      '<script>alert(1)</script><img src="javascript:alert(1)" onerror="alert(2)">',
      lesson,
      course,
    );
  assert.doesNotMatch(html, /<script|onerror|javascript:/i);
});
test('keeps KaTeX output while rejecting authored SVG, styles, and trust commands', async () => {
  const course = await parseCourse('examples/showcase');
  const lesson = course.chapters[0].lessons[0];
  const html = rich(
    '<svg><path d="M0 0"></path></svg><span style="color:red">bad</span> $\\href{javascript:alert(1)}{x}$',
    lesson,
    course,
  );
  assert.doesNotMatch(html, /<svg|<path|style="color:red"|href="javascript:/i);
  assert.match(html, /class="katex/);
});
test('normalizes supported YouTube references for iframe embeds', () => {
  assert.equal(youtubeVideoId('youtube:Dw_tGRblTXk'), 'Dw_tGRblTXk');
  assert.equal(youtubeVideoId('https://www.youtube.com/watch?v=Dw_tGRblTXk'), 'Dw_tGRblTXk');
  assert.equal(youtubeVideoId('https://youtu.be/Dw_tGRblTXk'), 'Dw_tGRblTXk');
  assert.equal(youtubeVideoId('https://www.youtube.com/embed/Dw_tGRblTXk'), 'Dw_tGRblTXk');
});
