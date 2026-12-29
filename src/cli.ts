#!/usr/bin/env node
import { createRequire } from 'node:module';
import { Command, Option } from 'commander';
import { compile, compileSingleFile } from './compiler.js';
import { downlevel, writePackage } from './downlevel.js';
import { packageFeatures } from './features.js';
import type { Diagnostic, McfPackage, McfVersion } from './model.js';
import { ValidationError } from './model.js';
import {
  capabilities,
  parsePackage,
  parsePackageSet,
  validatePackage,
  type ParseOptions,
} from './package.js';

const require = createRequire(import.meta.url);
const packageJson = require('../../package.json') as { version: string };
const program = new Command()
  .name('mcf')
  .description('Validate, inspect, and compile MCF 1.0, 1.1, and 1.2-rc.1 packages')
  .version(packageJson.version);

type CommonOptions = {
  expectedVersion?: McfVersion;
  format?: 'text' | 'json';
  package?: string[];
  allowRemote?: boolean;
};
const collect = (value: string, previous: string[]) => [...previous, value];
function common(command: Command, diagnostics = true): Command {
  command
    .addOption(
      new Option('--expected-version <version>', 'require the detected MCF source version').choices(
        ['1.0', '1.1', '1.2-rc.1'],
      ),
    )
    .option(
      '--package <path>',
      'dependency/package-set input (repeatable)',
      collect,
      [] as string[],
    )
    .option('--allow-remote', 'allow remote resource fetching (disabled by default)');
  if (diagnostics)
    command.addOption(
      new Option('--format <format>', 'diagnostic output format')
        .choices(['text', 'json'])
        .default('text'),
    );
  return command;
}
function options(value: CommonOptions): ParseOptions {
  return {
    expectedVersion: value.expectedVersion,
    allowRemoteResources: value.allowRemote ?? false,
    packageInputs: value.package ?? [],
  };
}
function printDiagnostics(diagnostics: Diagnostic[], format: 'text' | 'json' = 'text') {
  if (format === 'json') console.log(JSON.stringify({ diagnostics }, null, 2));
  else
    for (const item of diagnostics)
      console.error(
        `${item.severity.toUpperCase()} ${item.code} ${item.file}${item.location?.line ? `:${item.location.line}:${item.location.column ?? 1}` : ''}: ${item.message}`,
      );
}
function exitCode(diagnostics: Diagnostic[]): number {
  if (diagnostics.some((item) => item.code === 'MCF_VERSION_UNSUPPORTED')) return 3;
  if (diagnostics.some((item) => item.code === 'MCF_EXTENSION_REQUIRED_UNSUPPORTED')) return 4;
  if (diagnostics.some((item) => item.code === 'MCF_SECURITY_POLICY_REJECTED')) return 5;
  return 2;
}
function fail(error: unknown, format: 'text' | 'json' = 'text'): never {
  if (error instanceof ValidationError) {
    printDiagnostics(error.issues, format);
    process.exit(exitCode(error.issues));
  }
  const operational: Diagnostic = {
    code: 'MCF_OPERATIONAL_FAILURE',
    severity: 'error',
    file: '',
    message: (error as Error).message,
  };
  printDiagnostics([operational], format);
  process.exit(1);
}
async function closedSet(primary: string, value: CommonOptions): Promise<McfPackage | undefined> {
  if (!value.package?.length) return;
  const packages = await parsePackageSet({
    packages: [primary, ...value.package],
    ...options(value),
  });
  return packages[0];
}

common(program.command('validate').argument('<package>', 'MCF package directory or .mcf.zip'))
  .description('validate a package using its exact declared MCF version')
  .action(async (input: string, value: CommonOptions) => {
    try {
      if (value.package?.length) {
        const parsed = await closedSet(input, value);
        if (value.format === 'json')
          console.log(
            JSON.stringify(
              {
                valid: true,
                mcf: parsed?.mcf,
                kind: parsed?.kind,
                diagnostics: parsed?.diagnostics ?? [],
              },
              null,
              2,
            ),
          );
        else
          console.log(`Valid MCF ${parsed?.mcf} ${parsed?.kind}: ${parsed?.title} (${parsed?.id})`);
        return;
      }
      const result = await validatePackage(input, options(value));
      if (!result.valid) {
        printDiagnostics(result.diagnostics, value.format);
        process.exit(exitCode(result.diagnostics));
      }
      if (value.format === 'json') console.log(JSON.stringify(result, null, 2));
      else {
        for (const item of result.diagnostics) printDiagnostics([item], 'text');
        console.log(
          `Valid MCF ${result.version} ${result.kind}: ${result.package?.title} (${result.package?.id})`,
        );
      }
    } catch (error) {
      fail(error, value.format);
    }
  });

common(program.command('inspect').argument('<package>', 'MCF package directory or .mcf.zip'))
  .description('inspect package identity, structure, dependencies, and required capabilities')
  .action(async (input: string, value: CommonOptions) => {
    try {
      const parsed = (await closedSet(input, value)) ?? (await parsePackage(input, options(value)));
      const lessons =
        parsed.kind === 'course'
          ? parsed.chapters.flatMap((chapter) => chapter.lessons)
          : parsed.kind === 'module'
            ? parsed.lessons
            : parsed.kind === 'lesson'
              ? [parsed.lesson]
              : [];
      const requiredExtensions = Object.entries(parsed.extensions ?? {})
        .filter(([, extension]) => extension.required)
        .map(([name]) => name);
      const report = {
        mcf: parsed.mcf,
        kind: parsed.kind,
        id: parsed.id,
        package_version: parsed.version,
        source_type: parsed.sourceType,
        entry_structure:
          parsed.kind === 'course'
            ? parsed.chapters.map((chapter) => ({
                id: chapter.id,
                lessons: chapter.lessons.map((lesson) => lesson.id),
              }))
            : parsed.kind === 'module'
              ? parsed.lessons.map((lesson) => lesson.id)
              : parsed.kind === 'lesson' || parsed.kind === 'question_bank'
                ? parsed.entry
                : (parsed.assets ?? []).map((asset) => asset.id),
        dependencies: (parsed.relationships ?? []).filter(
          (relationship) => relationship.type === 'requires',
        ),
        required_extensions: requiredExtensions,
        detected_capabilities: {
          activity_types: [
            ...new Set(
              lessons.flatMap((lesson) => lesson.activities.map((activity) => activity.type)),
            ),
          ],
          // Checks in worked examples and referenced bank questions count too.
          ...packageFeatures(parsed),
          remote_resources: lessons.some((lesson) =>
            lesson.activities.some((activity) => /(?:https:|youtube:)/i.test(activity.content)),
          ),
        },
        diagnostics: parsed.diagnostics,
      };
      if (value.format === 'json') console.log(JSON.stringify(report, null, 2));
      else {
        console.log(`MCF version: ${report.mcf}`);
        console.log(`Package kind: ${report.kind}`);
        console.log(
          `Package: ${report.id}${report.package_version ? ` @ ${report.package_version}` : ''}`,
        );
        console.log(`Source: ${report.source_type}`);
        console.log(`Entry structure: ${JSON.stringify(report.entry_structure)}`);
        console.log(`Dependencies: ${JSON.stringify(report.dependencies)}`);
        console.log(`Required extensions: ${requiredExtensions.join(', ') || '(none)'}`);
        console.log(`Detected capabilities: ${JSON.stringify(report.detected_capabilities)}`);
      }
    } catch (error) {
      fail(error, value.format);
    }
  });

program
  .command('capabilities')
  .description('print the truthful mcf-npm capability declaration')
  .addOption(
    new Option('--format <format>', 'output format').choices(['json', 'yaml']).default('json'),
  )
  .action(async (value: { format: 'json' | 'yaml' }) => {
    const declaration = capabilities(packageJson.version);
    if (value.format === 'json') console.log(JSON.stringify(declaration, null, 2));
    else {
      const { stringify } = await import('yaml');
      console.log(stringify(declaration).trimEnd());
    }
  });

common(
  program
    .command('compile')
    .argument('<package>', 'MCF course, module, or lesson directory or .mcf.zip')
    .option('-o, --output <directory>', 'course library output')
    .option('--single-file <file>', 'standalone HTML output'),
)
  .description('compile a course, module, or lesson to directory or standalone HTML output')
  .action(
    async (input: string, value: CommonOptions & { output?: string; singleFile?: string }) => {
      try {
        if (value.output && value.singleFile)
          throw new Error('--output and --single-file are mutually exclusive.');
        await closedSet(input, value);
        if (value.singleFile) {
          const result = await compileSingleFile(input, value.singleFile, options(value));
          console.log(`Compiled MCF ${result.course.mcf} ${result.course.title} to ${result.file}`);
        } else {
          const result = await compile(input, value.output ?? 'courses', options(value));
          console.log(
            `Compiled MCF ${result.course.mcf} ${result.course.title} to ${result.directory}`,
          );
        }
      } catch (error) {
        fail(error, value.format);
      }
    },
  );

program
  .command('downlevel')
  .argument('<package>', 'MCF 1.2-rc.1 package directory or .mcf.zip')
  .requiredOption('-o, --output <directory>', 'new or empty folder for the MCF 1.1 package')
  .addOption(
    new Option('--format <format>', 'report output format')
      .choices(['text', 'json'])
      .default('text'),
  )
  .description('write an MCF 1.1 package; figures become text and new questions are not graded')
  .action(async (input: string, value: { output: string; format: 'text' | 'json' }) => {
    try {
      const { files, report } = await downlevel(input);
      await writePackage(files, value.output);
      if (value.format === 'json') console.log(JSON.stringify({ report }, null, 2));
      else {
        for (const entry of report)
          console.log(`${entry.file}: ${entry.type} "${entry.object}" lost: ${entry.lost}`);
        console.log(
          `Wrote MCF 1.1 to ${value.output}. Give it a new package version before publishing.`,
        );
      }
    } catch (error) {
      fail(error, value.format);
    }
  });

await program.parseAsync();
