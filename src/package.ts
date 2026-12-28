import yaml from 'js-yaml';
import type { Course, Diagnostic, McfPackage, McfVersion, PackageKind } from './model.js';
import { ValidationError } from './model.js';
import { openPackageSource } from './package-reader.js';
import { parseCourse10 } from './parser.js';
import { context, parsePackage11, readText } from './parser11.js';
import { validateSchema, type SchemaSet } from './schema.js';
import { schemas as schemas11 } from './schemas11.js';
import { diagnostic, object, parseYaml } from './yaml-profile.js';

export interface ParseOptions {
  expectedVersion?: McfVersion;
  supportedExtensions?: string[];
  allowRemoteResources?: boolean;
  /** Additional packages for closed-set relationship and question-reference resolution. */
  packageInputs?: string[];
}
export interface PackageSetOptions extends ParseOptions {
  packages: string[];
}
export interface ValidationResult {
  valid: boolean;
  version?: McfVersion;
  kind?: PackageKind;
  package?: McfPackage;
  diagnostics: Diagnostic[];
}

const VERSIONS: readonly McfVersion[] = ['1.0', '1.1', '1.2-rc.1'];

export async function validatePackage(
  input: string,
  options: ParseOptions = {},
): Promise<ValidationResult> {
  const diagnostics: Diagnostic[] = [];
  const invalid = (code: string, message: string, version?: McfVersion): ValidationResult => {
    diagnostics.push(diagnostic(code, 'manifest.yaml', message));
    return { valid: false, ...(version ? { version } : {}), diagnostics };
  };
  const source = await openPackageSource(input, diagnostics);
  if (!source) return { valid: false, diagnostics };
  let text: string;
  try {
    text = await readText(source.root, 'manifest.yaml');
  } catch (error) {
    return error instanceof TypeError
      ? invalid('MCF_YAML_INVALID', 'The file is not UTF-8 text.')
      : invalid('MCF_PACKAGE_ENTRY_MISSING', 'Package root has no manifest.yaml.');
  }
  const profile: Diagnostic[] = [];
  let manifest = parseYaml(text, 'manifest.yaml', profile);
  let declared = object(manifest.value)?.mcf;
  // The restricted YAML profile came with 1.1.
  if (!manifest.valid && declaresVersion10(text)) declared = '1.0';
  else if (!manifest.valid) return { valid: false, diagnostics: [...diagnostics, ...profile] };
  else if (!object(manifest.value))
    return invalid('MCF_SCHEMA_INVALID', 'The manifest must be one YAML mapping.');
  if (!VERSIONS.includes(declared as McfVersion))
    return invalid('MCF_VERSION_UNSUPPORTED', `Unsupported MCF version "${String(declared)}".`);
  const version = declared as McfVersion;
  if (options.expectedVersion && options.expectedVersion !== version)
    return invalid(
      'MCF_VERSION_UNSUPPORTED',
      `Expected MCF ${options.expectedVersion}, but the package declares ${version}.`,
      version,
    );
  let parsed: McfPackage | undefined;
  if (version === '1.0') {
    // ZIP is transport only. Safe extraction happens before exact version
    // dispatch, so no 1.1 source semantics leak into the 1.0 parser.
    try {
      parsed = await parseCourse10(source.root);
      parsed.sourceType = source.sourceType;
      parsed.diagnostics = diagnostics;
    } catch (error) {
      if (error instanceof ValidationError) diagnostics.push(...error.issues);
      else return invalid('MCF_SCHEMA_INVALID', (error as Error).message, version);
    }
  } else {
    const v12 = version === '1.2-rc.1' ? await import('./version12.js') : undefined;
    if (v12)
      manifest = parseYaml(text, 'manifest.yaml', diagnostics, 'MCF_YAML_INVALID', {
        strictScalars: true,
      });
    if (manifest.valid)
      parsed = await parsePackage11(
        source.root,
        manifest,
        context({
          issues: diagnostics,
          supportedExtensions: new Set(options.supportedExtensions ?? []),
          ...(v12 ? { v12 } : {}),
        }),
        source.sourceType,
      );
  }
  return {
    valid: !!parsed && !diagnostics.some((item) => item.severity === 'error'),
    version,
    kind:
      parsed?.kind ??
      (version === '1.0'
        ? 'course'
        : ((object(manifest.value)?.kind as PackageKind | undefined) ?? 'course')),
    package: parsed,
    diagnostics,
  };
}
function declaresVersion10(text: string): boolean {
  try {
    return object(yaml.load(text, { schema: yaml.CORE_SCHEMA }))?.mcf === '1.0';
  } catch {
    return false;
  }
}

export async function parsePackage(input: string, options: ParseOptions = {}): Promise<McfPackage> {
  const result = await validatePackage(input, options);
  if (!result.valid || !result.package) throw new ValidationError(result.diagnostics);
  return result.package;
}

export async function parsePackageSet(options: PackageSetOptions): Promise<McfPackage[]> {
  // One after the other: a browser host mounts files in one place, and errors keep their order.
  const parsed: McfPackage[] = [];
  for (const input of options.packages) parsed.push(await parsePackage(input, options));
  const diagnostics: Diagnostic[] = [];
  const identities = new Map<string, McfPackage>();
  for (const item of parsed) {
    const identity = `${item.id}\0${item.version ?? ''}`;
    if (identities.has(identity))
      diagnostics.push(
        diagnostic(
          'MCF_PACKAGE_ID_COLLISION',
          'manifest.yaml',
          `Package identity (${item.id}, ${item.version ?? ''}) occurs more than once.`,
        ),
      );
    identities.set(identity, item);
  }
  const ids = new Set(parsed.map((item) => item.id));
  const banks = new Map(
    parsed.filter((item) => item.kind === 'question_bank').map((item) => [item.id, item]),
  );
  for (const item of parsed) {
    for (const relationship of item.relationships ?? [])
      if (relationship.type === 'requires' && !ids.has(relationship.package))
        diagnostics.push(
          diagnostic(
            'MCF_RELATIONSHIP_UNRESOLVED',
            'manifest.yaml',
            `Required package "${relationship.package}" is absent from the closed package set.`,
          ),
        );
    const lessons =
      item.kind === 'course'
        ? item.chapters.flatMap((chapter) => chapter.lessons)
        : item.kind === 'module'
          ? item.lessons
          : item.kind === 'lesson'
            ? [item.lesson]
            : [];
    for (const lesson of lessons)
      for (const activity of lesson.activities)
        for (const reference of activity.question_references ?? []) {
          const bank = banks.get(reference.bank);
          const question = bank?.questions.find((candidate) => candidate.id === reference.question);
          if (!question)
            diagnostics.push(
              diagnostic(
                'MCF_QUESTION_BANK_REFERENCE_UNRESOLVED',
                lesson.source,
                `Question reference ${reference.bank}:${reference.question} does not resolve.`,
              ),
            );
          else {
            activity.questions.push({ ...question, source_reference: reference });
          }
        }
  }
  if (diagnostics.length) throw new ValidationError(diagnostics);
  return parsed;
}

export async function parseCourse(input: string, options: ParseOptions = {}): Promise<Course> {
  const parsed = options.packageInputs?.length
    ? (
        await parsePackageSet({
          ...options,
          packageInputs: [],
          packages: [input, ...options.packageInputs],
        })
      )[0]
    : await parsePackage(input, options);
  if (parsed.kind === 'course') return parsed;
  if (parsed.kind === 'module' || parsed.kind === 'lesson') {
    const lessons = parsed.kind === 'module' ? parsed.lessons : [parsed.lesson];
    return {
      ...parsed,
      kind: 'course',
      sourceKind: parsed.kind,
      chapters: [{ id: parsed.id, title: parsed.title, source: '', lessons }],
    };
  }
  throw new ValidationError([
    diagnostic(
      'MCF_PACKAGE_KIND_UNSUPPORTED',
      'manifest.yaml',
      `Compilation requires a course, module, or lesson package; received ${parsed.kind}.`,
    ),
  ]);
}

export interface CapabilityDeclaration {
  mcf_capabilities: '1.2-rc.1';
  implementation: { name: string; version: string };
  mcf_versions: McfVersion[];
  conformance: [];
  package_kinds: PackageKind[];
  question_types: string[];
  activity_types: string[];
  features: string[];
  extensions: string[];
}

export function capabilities(implementationVersion = '0.0.0'): CapabilityDeclaration {
  return {
    mcf_capabilities: '1.2-rc.1',
    implementation: { name: 'mcf-npm', version: implementationVersion },
    mcf_versions: [...VERSIONS],
    // No class is claimed: nobody can claim conformance to a release candidate.
    conformance: [],
    package_kinds: ['course', 'module', 'lesson', 'question_bank', 'asset_collection'],
    question_types: [
      'multiple_choice',
      'multiple_select',
      'true_false',
      'numeric',
      'short_answer',
      'essay',
      'open_response',
      'matching',
      'ordering',
      'expression',
      'matrix',
      'manipulative',
      'observation',
      'code',
    ],
    activity_types: ['notes', 'practice', 'assessment', 'assignment'],
    features: [
      'archive',
      'accessibility_assets',
      'completion',
      'rubrics',
      'question_banks',
      'figure',
      'figure.plot',
      'figure.diagram',
      'figure.space',
      'figure.flow',
      'figure.timeline',
      'figure.circuit',
      'figure.table',
      'figure.model',
      'figure.data',
      'steps',
      'feedback_cases',
    ],
    extensions: [],
  };
}

/** Validate a capability document of MCF 1.1 or 1.2-rc.1 (Section 20). */
export async function validateCapabilities(value: unknown): Promise<Diagnostic[]> {
  const version = object(value)?.mcf_capabilities;
  const schemas = version === '1.2-rc.1' ? (await import('./schemas12.js')).schemas : schemas11;
  return capabilityFaults(schemas, value);
}
/** The same for a document of MCF 1.1. */
export function validateCapabilityDeclaration(value: unknown): Diagnostic[] {
  return capabilityFaults(schemas11, value);
}
const capabilityFaults = (schemas: SchemaSet, value: unknown) =>
  validateSchema(schemas, 'capabilities', value).map((error) =>
    diagnostic(
      'MCF_SCHEMA_INVALID',
      'capabilities.yaml',
      `${error.path.join('.')}: ${error.message}`,
    ),
  );
