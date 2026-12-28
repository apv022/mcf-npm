/**
 * A small JSON Schema (2020-12) validator for the published MCF schemas. It knows the
 * keywords that those schemas use and throws on any other, so an unnoticed keyword
 * cannot weaken validation. It compiles nothing at run time, which keeps it usable under
 * a strict content security policy.
 */
import { parse as parseLanguage } from 'bcp-47';

type Schema = boolean | { [keyword: string]: any };
export type SchemaSet = Record<string, Schema>;
export interface SchemaError {
  /** Keys from the validated value to the faulty one. */
  path: Array<string | number>;
  keyword: string;
  /** Names of the schema definitions that lead to the fault, outermost first. */
  definitions: string[];
  message: string;
}
interface Result {
  errors: SchemaError[];
  /** Properties that some subschema has looked at, for `unevaluatedProperties`. */
  seen: Set<string>;
}
interface Place {
  set: SchemaSet;
  document: string;
  path: Array<string | number>;
  definitions: string[];
}

const ANNOTATIONS = new Set([
  '$defs',
  '$comment',
  'default',
  'title',
  'description',
  'then',
  'else',
]);
const patterns = new Map<string, RegExp>();
function matches(pattern: string, value: string): boolean {
  let compiled = patterns.get(pattern);
  if (!compiled) patterns.set(pattern, (compiled = new RegExp(pattern, 'u')));
  return compiled.test(value);
}

export function isLanguageTag(value: string): boolean {
  let failed = false;
  const parsed = parseLanguage(value, { normalize: false, warning: () => void (failed = true) });
  return (
    !failed && !!(parsed.language || parsed.irregular || parsed.regular || parsed.privateuse.length)
  );
}
/** RFC 3986 shape of an absolute URI. */
export function isUri(value: string): boolean {
  return (
    /^[A-Za-z][A-Za-z0-9+.-]*:(?:[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=]|%[0-9A-Fa-f]{2})+$/.test(
      value,
    ) && !/^https?:(?!\/\/[^/?#])/i.test(value)
  );
}

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}
function hasType(value: unknown, type: string): boolean {
  return type === 'integer' ? Number.isInteger(value) : typeOf(value) === type;
}
export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeOf(a) !== typeOf(b) || a === null || typeof a !== 'object') return false;
  if (Array.isArray(a))
    return a.length === (b as unknown[]).length && a.every((x, i) => equal(x, (b as any)[i]));
  const keys = Object.keys(a as object);
  return (
    keys.length === Object.keys(b as object).length &&
    keys.every((key) => Object.hasOwn(b as object, key) && equal((a as any)[key], (b as any)[key]))
  );
}
function key(value: unknown): string {
  return typeof value === 'object' ? JSON.stringify(value) : `${typeof value}:${String(value)}`;
}
function show(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function check(schema: Schema, value: unknown, at: Place): Result {
  const seen = new Set<string>();
  const errors: SchemaError[] = [];
  const fail = (keyword: string, message: string, path = at.path) =>
    void errors.push({ path, keyword, definitions: at.definitions, message });
  if (schema === true) return { errors, seen };
  if (schema === false) {
    fail('false', 'This field is not allowed here.');
    return { errors, seen };
  }
  const merge = (result: Result) => {
    errors.push(...result.errors);
    for (const name of result.seen) seen.add(name);
  };
  const child = (name: string | number, sub: Schema, item: unknown) =>
    check(sub, item, { ...at, path: [...at.path, name] });
  const object = typeOf(value) === 'object' ? (value as Record<string, unknown>) : undefined;
  const list = Array.isArray(value) ? value : undefined;
  let unevaluated: Schema | undefined;

  for (const [keyword, rule] of Object.entries(schema)) {
    if (ANNOTATIONS.has(keyword)) continue;
    switch (keyword) {
      case '$ref': {
        const [file, pointer] = String(rule).split('#');
        const document = file ? file.replace('.schema.json', '') : at.document;
        const name = pointer ? pointer.replace('/$defs/', '') : document;
        const root = at.set[document] as any;
        const target = pointer ? root?.$defs?.[name] : root;
        if (target === undefined) throw new Error(`Unknown schema reference ${rule}.`);
        merge(check(target, value, { ...at, document, definitions: [...at.definitions, name] }));
        break;
      }
      case 'type':
        if (![rule].flat().some((type: string) => hasType(value, type))) {
          fail('type', `Expected ${[rule].flat().join(' or ')}, found ${show(value)}.`);
          // Every other keyword would only repeat the same fault.
          return { errors, seen };
        }
        break;
      case 'const':
        if (!equal(value, rule)) fail('const', `Expected ${show(rule)}, found ${show(value)}.`);
        break;
      case 'enum':
        if (!rule.some((item: unknown) => equal(item, value)))
          fail('enum', `Expected one of ${rule.map(show).join(', ')}, found ${show(value)}.`);
        break;
      case 'pattern':
        if (typeof value === 'string' && !matches(rule, value))
          fail('pattern', `${show(value)} does not have the required form.`);
        break;
      case 'minLength':
        if (typeof value === 'string' && value.length < rule)
          fail('minLength', 'The text must not be empty.');
        break;
      case 'format':
        if (
          typeof value === 'string' &&
          !(rule === 'bcp47' ? isLanguageTag(value) : rule === 'uri' ? isUri(value) : undefined)
        )
          fail(
            'format',
            `${show(value)} is not a valid ${rule === 'bcp47' ? 'BCP 47 language tag' : 'absolute URI'}.`,
          );
        break;
      case 'minimum':
        if (typeof value === 'number' && value < rule) fail(keyword, `Must be at least ${rule}.`);
        break;
      case 'exclusiveMinimum':
        if (typeof value === 'number' && value <= rule) fail(keyword, `Must be above ${rule}.`);
        break;
      case 'maximum':
        if (typeof value === 'number' && value > rule) fail(keyword, `Must be at most ${rule}.`);
        break;
      case 'minItems':
        if (list && list.length < rule)
          fail(keyword, `Needs at least ${rule} ${rule === 1 ? 'entry' : 'entries'}.`);
        break;
      case 'maxItems':
        if (list && list.length > rule) fail(keyword, `Has more than ${rule} entries.`);
        break;
      case 'uniqueItems':
        if (list && rule && new Set(list.map(key)).size !== list.length)
          fail(keyword, 'Entries must not repeat.');
        break;
      case 'items':
        list?.forEach((item, index) => errors.push(...child(index, rule, item).errors));
        break;
      case 'contains':
        if (list && !list.some((item, index) => !child(index, rule, item).errors.length))
          fail(keyword, 'A required entry is missing.');
        break;
      case 'required':
        for (const name of rule)
          if (object && !Object.hasOwn(object, name))
            fail(keyword, `The field "${name}" is required.`);
        break;
      case 'dependentRequired':
        for (const [name, needed] of Object.entries(rule as Record<string, string[]>))
          if (object && Object.hasOwn(object, name))
            for (const other of needed)
              if (!Object.hasOwn(object, other)) fail(keyword, `"${name}" requires "${other}".`);
        break;
      case 'minProperties':
        if (object && Object.keys(object).length < rule)
          fail(keyword, `Needs at least ${rule} ${rule === 1 ? 'entry' : 'entries'}.`);
        break;
      case 'propertyNames':
        for (const name of Object.keys(object ?? {}))
          for (const error of child(name, rule, name).errors)
            errors.push({ ...error, keyword: 'propertyNames' });
        break;
      case 'properties':
        for (const [name, sub] of Object.entries(rule as Record<string, Schema>))
          if (object && Object.hasOwn(object, name)) {
            seen.add(name);
            errors.push(...child(name, sub, object[name]).errors);
          }
        break;
      case 'additionalProperties':
        for (const name of Object.keys(object ?? {}))
          if (!Object.hasOwn(schema.properties ?? {}, name)) {
            seen.add(name);
            if (rule === false) fail(keyword, `Unknown field "${name}".`, [...at.path, name]);
            else errors.push(...child(name, rule, object![name]).errors);
          }
        break;
      case 'unevaluatedProperties':
        unevaluated = rule;
        break;
      case 'allOf':
        for (const sub of rule) merge(check(sub, value, at));
        break;
      case 'anyOf':
      case 'oneOf': {
        const results: Result[] = rule.map((sub: Schema) => check(sub, value, at));
        const good = results.filter((result) => !result.errors.length);
        if (good.length === 1 || (good.length && keyword === 'anyOf'))
          for (const result of good) merge(result);
        else if (good.length) fail(keyword, 'Fields that exclude each other are used together.');
        else merge(nearest(results, at.path.length));
        break;
      }
      case 'not':
        if (!check(rule, value, at).errors.length)
          fail(keyword, `${show(value)} is not allowed here.`);
        break;
      case 'if': {
        const condition = check(rule, value, at);
        const branch = condition.errors.length ? schema.else : schema.then;
        if (!condition.errors.length) for (const name of condition.seen) seen.add(name);
        if (branch !== undefined) merge(check(branch, value, at));
        break;
      }
      default:
        throw new Error(`Unsupported schema keyword "${keyword}".`);
    }
  }
  if (unevaluated === false)
    for (const name of Object.keys(object ?? {}))
      if (!seen.has(name)) {
        seen.add(name);
        fail('unevaluatedProperties', `The field "${name}" is not allowed here.`, [
          ...at.path,
          name,
        ]);
      }
  return { errors, seen };
}

/** Of several alternatives that all failed, the faults of the one that was meant. */
function nearest(results: Result[], level: number): Result {
  const depth = (result: Result) => Math.max(...result.errors.map((error) => error.path.length));
  // An alternative of another type (a string where a mapping was written) was not meant.
  const meant = results.filter(
    (result) =>
      !result.errors.some((error) => error.keyword === 'type' && error.path.length === level),
  );
  return (meant.length ? meant : results).reduce((best, item) =>
    depth(item) > depth(best) ||
    (depth(item) === depth(best) && item.errors.length < best.errors.length)
      ? item
      : best,
  );
}

/** Validate against a document of a schema set, or against one of its definitions. */
export function validateSchema(
  set: SchemaSet,
  document: string,
  value: unknown,
  definition?: string,
): SchemaError[] {
  const root = set[document] as any;
  const schema = definition ? root?.$defs?.[definition] : root;
  if (schema === undefined) throw new Error(`Unknown schema ${document}/${definition ?? ''}.`);
  const { errors } = check(schema, value, {
    set,
    document,
    path: [],
    definitions: [definition ?? document],
  });
  // `allOf` can reach one field on several ways; one fault is reported once.
  const known = new Set<string>();
  return errors.filter((error) => {
    const identity = JSON.stringify([error.path, error.keyword]);
    return !known.has(identity) && known.add(identity);
  });
}
