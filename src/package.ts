import fs from 'node:fs/promises';
import path from 'node:path';
import type { Course, Diagnostic, McfPackage, McfVersion, PackageKind } from './model.js';
import { ValidationError } from './model.js';
import { openPackageSource } from './package-reader.js';
import { parseCourse10 } from './parser.js';
import { parsePackage11 } from './parser11.js';
import { diagnostic, object, parseMcfYaml } from './yaml-profile.js';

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

async function manifestAt(root: string, issues: Diagnostic[]) {
  try {
    return (
      object(
        parseMcfYaml(
          await fs.readFile(path.join(root, 'manifest.yaml'), 'utf8'),
          'manifest.yaml',
          issues,
        ),
      ) ?? {}
    );
  } catch {
    issues.push(
      diagnostic(
        'MCF_PACKAGE_ENTRY_MISSING',
        'manifest.yaml',
        'Package root has no manifest.yaml.',
      ),
    );
    return {};
  }
}

export async function validatePackage(
  input: string,
  options: ParseOptions = {},
): Promise<ValidationResult> {
  const diagnostics: Diagnostic[] = [];
  const source = await openPackageSource(input, diagnostics);
  if (!source) return { valid: false, diagnostics };
  const manifest = await manifestAt(source.root, diagnostics);
  const declared = manifest.mcf;
  if (declared !== '1.0' && declared !== '1.1') {
    diagnostics.push(
      diagnostic(
        'MCF_VERSION_UNSUPPORTED',
        'manifest.yaml',
        `Unsupported MCF version "${String(declared)}".`,
      ),
    );
    return { valid: false, diagnostics };
  }
  if (options.expectedVersion && options.expectedVersion !== declared)
    diagnostics.push(
      diagnostic(
        'MCF_VERSION_UNSUPPORTED',
        'manifest.yaml',
        `Expected MCF ${options.expectedVersion}, but the package declares ${declared}.`,
      ),
    );
  let parsed: McfPackage | undefined;
  if (!diagnostics.some((item) => item.severity === 'error')) {
    if (declared === '1.0') {
      // ZIP is transport only. Safe extraction happens before exact version
      // dispatch, so no 1.1 source semantics leak into the 1.0 parser.
      try {
        parsed = await parseCourse10(source.root);
        parsed.sourceType = source.sourceType;
        parsed.diagnostics = diagnostics;
      } catch (error) {
        if (error instanceof ValidationError) diagnostics.push(...error.issues);
        else
          diagnostics.push(
            diagnostic('MCF_SCHEMA_INVALID', 'manifest.yaml', (error as Error).message),
          );
      }
    } else
      parsed = await parsePackage11(
        source.root,
        manifest,
        diagnostics,
        source.sourceType,
        new Set(options.supportedExtensions ?? []),
      );
  }
  return {
    valid: !diagnostics.some((item) => item.severity === 'error'),
    version: declared,
    kind:
      parsed?.kind ??
      (declared === '1.0' ? 'course' : ((manifest.kind as PackageKind) ?? 'course')),
    package: parsed,
    diagnostics,
  };
}

export async function parsePackage(input: string, options: ParseOptions = {}): Promise<McfPackage> {
  const result = await validatePackage(input, options);
  if (!result.valid || !result.package) throw new ValidationError(result.diagnostics);
  return result.package;
}

export async function parsePackageSet(options: PackageSetOptions): Promise<McfPackage[]> {
  const parsed = await Promise.all(options.packages.map((input) => parsePackage(input, options)));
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
  mcf_capabilities: '1.1';
  implementation: { name: string; version: string };
  mcf_versions: McfVersion[];
  conformance: [];
  package_kinds: PackageKind[];
  question_types: string[];
  features: string[];
  extensions: string[];
  limits: Record<string, number>;
}

export function capabilities(implementationVersion = '0.0.0'): CapabilityDeclaration {
  return {
    mcf_capabilities: '1.1',
    implementation: { name: 'mcf-npm', version: implementationVersion },
    mcf_versions: ['1.0', '1.1'],
    // This declaration is deliberately concrete: full conformance classes are
    // not claimed until the complete canonical runner is green.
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
    ],
    features: [
      'directory',
      'archive',
      'structured_diagnostics',
      'static_course_compilation',
      'standalone_html',
      'accessibility_assets',
      'closed_package_sets',
    ],
    extensions: [],
    limits: {
      archive_entries: 4096,
      archive_entry_bytes: 64 * 1024 * 1024,
      archive_total_bytes: 512 * 1024 * 1024,
      archive_compression_ratio: 200,
      completion_depth: 8,
    },
  };
}

export function validateCapabilityDeclaration(value: unknown): Diagnostic[] {
  const issues: Diagnostic[] = [];
  const data = value && typeof value === 'object' && !Array.isArray(value) ? (value as any) : {};
  const requiredArrays = ['mcf_versions', 'conformance', 'package_kinds', 'question_types'];
  if (
    data.mcf_capabilities !== '1.1' ||
    !data.implementation ||
    typeof data.implementation.name !== 'string' ||
    typeof data.implementation.version !== 'string' ||
    requiredArrays.some((key) => !Array.isArray(data[key]))
  )
    issues.push(
      diagnostic(
        'MCF_SCHEMA_INVALID',
        'capabilities.yaml',
        'Capability declaration has invalid required fields.',
      ),
    );
  if (
    Array.isArray(data.conformance) &&
    data.conformance.length &&
    (!data.mcf_versions?.includes('1.0') || !data.mcf_versions?.includes('1.1'))
  )
    issues.push(
      diagnostic(
        'MCF_SCHEMA_INVALID',
        'capabilities.yaml',
        'A conformance claim requires both MCF 1.0 and 1.1.',
      ),
    );
  return issues;
}
