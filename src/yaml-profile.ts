import {
  LineCounter,
  isAlias,
  isCollection,
  isMap,
  isNode,
  parseDocument,
  visit,
  type Document,
} from 'yaml';
import type { Diagnostic, SourceLocation } from './model.js';

export type Data = Record<string, unknown>;
export type YamlPath = ReadonlyArray<string | number>;

export function diagnostic(
  code: string,
  file: string,
  message: string,
  severity: Diagnostic['severity'] = 'error',
  object_id?: string,
  location?: SourceLocation,
): Diagnostic {
  return { code, file, message, severity, object_id, ...(location ? { location } : {}) };
}

export interface YamlOptions {
  /** Code for a repeated key; the general one by default. */
  duplicateCode?: string;
  /** Read plain scalars as Section 4 of MCF 1.2 defines them. */
  strictScalars?: boolean;
  /** Line of the file before the first line of `source`, 0 for a whole file. */
  lineOffset?: number;
}
export interface YamlResult {
  value: unknown;
  /** No fault was reported. */
  valid: boolean;
  /** Where the value at a path is written, or its nearest ancestor. */
  locate(path?: YamlPath): SourceLocation;
}

// YAML 1.2, c-printable: everything else must be escaped. Lone surrogates cannot occur in UTF-8.
// eslint-disable-next-line no-control-regex
const UNPRINTABLE = /[\0-\x08\x0B\x0C\x0E-\x1F\x7F-\x84\x86-\x9F\uFFFE\uFFFF]/;

/** The plain scalars of MCF 1.2, Section 4. Everything else is a string. */
const STRICT_SCALARS = [
  { tag: 'tag:yaml.org,2002:null', test: /^(?:~|null)?$/, resolve: () => null },
  {
    tag: 'tag:yaml.org,2002:bool',
    test: /^(?:true|false)$/,
    resolve: (text: string) => text === 'true',
  },
  { tag: 'tag:yaml.org,2002:int', test: /^[-+]?[0-9]+$/, resolve: Number },
  {
    tag: 'tag:yaml.org,2002:float',
    // The non-finite spellings are recognized so that they can be refused.
    test: /^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?$|^[-+]?\.(?:inf|Inf|INF)$|^\.(?:nan|NaN|NAN)$/,
    resolve: (text: string) =>
      /[iI][nN][fF]|[nN][aA][nN]/.test(text) ? Number.POSITIVE_INFINITY : Number(text),
  },
];

export function parseYaml(
  source: string,
  file: string,
  issues: Diagnostic[],
  code = 'MCF_YAML_INVALID',
  options: YamlOptions = {},
): YamlResult {
  try {
    return readYaml(source, file, issues, code, options);
  } catch (error) {
    // Deep nesting ends in a RangeError: a fault of the source before 1.2, which has a limit.
    const refused = options.strictScalars && error instanceof RangeError;
    issues.push(
      refused
        ? tooDeep(file)
        : diagnostic(code, file, `YAML cannot be read: ${(error as Error).message}`),
    );
    return { value: undefined, valid: false, locate: () => ({ line: 1 }) };
  }
}

/** Section 4 of MCF 1.2: 32 levels must be read; deeper ones may be refused. */
const MAX_DEPTH = 64;
const tooDeep = (file: string, location?: SourceLocation) =>
  diagnostic(
    'MCF_SECURITY_POLICY_REJECTED',
    file,
    `Lists and mappings are nested more than ${MAX_DEPTH} levels deep.`,
    'error',
    undefined,
    location,
  );

function readYaml(
  source: string,
  file: string,
  issues: Diagnostic[],
  code: string,
  options: YamlOptions,
): YamlResult {
  const lines = new LineCounter();
  const offset = options.lineOffset ?? 0;
  const position = (index: number): SourceLocation => {
    const { line, col } = lines.linePos(index);
    return { line: Math.max(1, line) + offset, column: Math.max(1, col) };
  };
  const failed: YamlResult = {
    value: undefined,
    valid: false,
    locate: () => ({ line: 1 + offset, column: 1 }),
  };
  const fail = (message: string, location?: SourceLocation, errorCode = code): YamlResult => {
    issues.push(diagnostic(errorCode, file, message, 'error', undefined, location));
    return failed;
  };
  if (source.startsWith('\uFEFF')) return fail('UTF-8 byte-order marks are not allowed.');
  // YAML ends a line at a lone carriage return too.
  source = source.replace(/\r\n?/g, '\n');
  const unprintable = UNPRINTABLE.exec(source);
  if (unprintable)
    return fail('Control characters must be escaped in YAML.', {
      line: source.slice(0, unprintable.index).split('\n').length + offset,
    });
  const document: Document = parseDocument(source, {
    schema: 'core',
    uniqueKeys: true,
    merge: false,
    prettyErrors: false,
    stringKeys: false,
    lineCounter: lines,
    ...(options.strictScalars
      ? {
          customTags: (tags) => [
            ...tags.filter(
              (tag) => typeof tag === 'string' || !/:(?:null|bool|int|float)$/.test(tag.tag),
            ),
            ...STRICT_SCALARS.map((scalar) => ({ ...scalar, default: true })),
          ],
        }
      : {}),
  });
  if (document.errors.length) {
    if (options.strictScalars && document.errors.some((e) => e.code === 'RESOURCE_EXHAUSTION')) {
      issues.push(tooDeep(file));
      return failed;
    }
    for (const error of document.errors)
      fail(
        error.message,
        position(error.pos[0]),
        error.code === 'DUPLICATE_KEY' ? (options.duplicateCode ?? 'MCF_YAML_DUPLICATE_KEY') : code,
      );
    return failed;
  }
  let fault: { message: string; range?: [number, number, number] | null } | undefined;
  let deep: SourceLocation | undefined;
  visit(document, (_key, node, path) => {
    if (!isNode(node)) return;
    // The path also has the document and the pairs of mappings.
    if (options.strictScalars && isCollection(node) && path.length > MAX_DEPTH) {
      if (path.filter(isCollection).length >= MAX_DEPTH) {
        deep = position(node.range?.[0] ?? 0);
        return visit.BREAK;
      }
    }
    const report = (message: string) => void (fault ??= { message, range: node.range });
    if (isAlias(node) || ('anchor' in node && node.anchor))
      report('Anchors and aliases are not allowed.');
    if (node.tag && !node.tag.startsWith('tag:yaml.org,2002:'))
      report('Custom tags are not allowed.');
    if (isMap(node))
      for (const pair of node.items) {
        const name = isNode(pair.key) ? pair.key.toJSON() : pair.key;
        if (typeof name !== 'string') report('Mapping keys must be strings.');
        if (name === '<<') report('Merge keys are not allowed.');
      }
  });
  if (deep) {
    issues.push(tooDeep(file, deep));
    return failed;
  }
  if (fault) return fail(fault.message, fault.range ? position(fault.range[0]) : undefined);
  const value = document.toJS({ maxAliasCount: 0 });
  if (!jsonCompatible(value))
    return fail('Only finite numbers, strings, booleans, null, lists, and mappings are allowed.');
  return {
    value,
    valid: true,
    locate(path = []) {
      for (let length = path.length; length >= 0; length--) {
        const node = length ? document.getIn(path.slice(0, length), true) : document.contents;
        if (isNode(node) && node.range) return position(node.range[0]);
      }
      return { line: 1 + offset, column: 1 };
    },
  };
}

/** Parse one YAML document and return its value, `{}` after a fault. */
export function parseMcfYaml(
  source: string,
  file: string,
  issues: Diagnostic[],
  code = 'MCF_YAML_INVALID',
  options: YamlOptions = {},
): unknown {
  const result = parseYaml(source, file, issues, code, options);
  return result.valid ? result.value : {};
}

function jsonCompatible(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(jsonCompatible);
  if (value === null || ['string', 'boolean'].includes(typeof value)) return true;
  // `!!binary`, `!!set`, and `!!timestamp` become host objects.
  return (
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.values(value as object).every(jsonCompatible)
  );
}

export function object(value: unknown): Data | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Data)
    : undefined;
}
