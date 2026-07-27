import { isAlias, isMap, parseDocument, visit, type Document } from 'yaml';
import type { Diagnostic } from './model.js';

export type Data = Record<string, unknown>;

export function diagnostic(
  code: string,
  file: string,
  message: string,
  severity: Diagnostic['severity'] = 'error',
  object_id?: string,
): Diagnostic {
  return { code, file, message, severity, object_id };
}

export function parseMcfYaml(
  source: string,
  file: string,
  issues: Diagnostic[],
  code = 'MCF_YAML_INVALID',
): unknown {
  if (source.startsWith('\uFEFF')) {
    issues.push(diagnostic(code, file, 'UTF-8 byte-order marks are not allowed.'));
    return {};
  }
  let document: Document;
  try {
    document = parseDocument(source, {
      schema: 'core',
      uniqueKeys: true,
      merge: false,
      prettyErrors: true,
    });
  } catch (error) {
    issues.push(diagnostic(code, file, (error as Error).message));
    return {};
  }
  for (const error of document.errors) {
    const duplicate = /map keys must be unique|duplicate key/i.test(error.message);
    issues.push(diagnostic(duplicate ? 'MCF_YAML_DUPLICATE_KEY' : code, file, error.message));
  }
  let profileInvalid = false;
  visit(document, (_key, unknownNode) => {
    const node = unknownNode as {
      anchor?: string;
      tag?: string;
      items?: Array<{ key?: { toJSON?: () => unknown } }>;
    };
    if (isAlias(node) || ('anchor' in node && node.anchor)) profileInvalid = true;
    if ('tag' in node && node.tag && !String(node.tag).startsWith('tag:yaml.org,2002:'))
      profileInvalid = true;
    if (isMap(unknownNode))
      for (const pair of (unknownNode as unknown as { items: Array<{ key?: unknown }> }).items)
        if (typeof (pair.key as { toJSON?: () => unknown })?.toJSON?.() !== 'string')
          profileInvalid = true;
  });
  if (profileInvalid)
    issues.push(
      diagnostic(
        code,
        file,
        'MCF YAML permits only JSON-compatible values with string keys and no tags, anchors, aliases, or merge keys.',
      ),
    );
  if (profileInvalid) return {};
  const value = document.toJS({ maxAliasCount: 0 });
  if (hasNonFinite(value))
    issues.push(diagnostic(code, file, 'Non-finite numbers are not permitted in MCF YAML.'));
  return value;
}

function hasNonFinite(value: unknown): boolean {
  if (typeof value === 'number') return !Number.isFinite(value);
  if (Array.isArray(value)) return value.some(hasNonFinite);
  return !!value && typeof value === 'object' && Object.values(value).some(hasNonFinite);
}

export function object(value: unknown): Data | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Data)
    : undefined;
}
