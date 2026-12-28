import { rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import type { Diagnostic } from './model.js';
import { diagnostic } from './yaml-profile.js';
import { readZip, ZipError, type ZipFile } from './zip.js';

export interface PackageSource {
  root: string;
  sourceType: 'directory' | 'archive';
}

/** The canonical package-reader profile of Section 21. */
export const ARCHIVE_LIMITS = {
  entries: 4096,
  entryBytes: 64 * 1024 * 1024,
  totalBytes: 512 * 1024 * 1024,
  ratio: 200,
};

export function validPackagePath(value: string): boolean {
  if (
    !value ||
    value.includes('\\') ||
    value.includes('\0') ||
    value.startsWith('/') ||
    /^[A-Za-z]:/.test(value) ||
    value.includes('//')
  )
    return false;
  return value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/** Names that are unsafe, or that a file system could take for one another. */
function checkNames(files: ZipFile[]): void {
  const seen = new Map<string, ZipFile>();
  for (const file of files) {
    const name = file.name.replace(/\/$/, '');
    if (!validPackagePath(name))
      throw new ZipError(
        `Unsafe entry name "${file.name}".`,
        name.split(/[/\\]/).includes('..') ? 'MCF_PATH_TRAVERSAL' : 'MCF_PATH_INVALID',
      );
    const folded = name.normalize('NFC').toLowerCase();
    const other = seen.get(folded);
    if (other && other.name.replace(/\/$/, '') === name)
      throw new ZipError(`The entry "${name}" occurs twice.`);
    if (other)
      throw new ZipError(
        `The entries "${other.name}" and "${file.name}" differ only in letter case or Unicode form.`,
        'MCF_SECURITY_POLICY_REJECTED',
      );
    seen.set(folded, file);
  }
  for (const file of files) {
    const segments = file.name.replace(/\/$/, '').normalize('NFC').toLowerCase().split('/');
    for (let length = 1; length < segments.length; length++)
      if (seen.get(segments.slice(0, length).join('/'))?.directory === false)
        throw new ZipError(`The entry "${file.name}" lies inside another file.`);
  }
}

const temporary = new Set<string>();
/** Archives are expanded into a private folder that lives as long as the process. */
async function temporaryFolder(): Promise<string> {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mcf-package-'));
  if (!temporary.size)
    process.once('exit', () => {
      for (const item of temporary) rmSync(item, { recursive: true, force: true });
    });
  temporary.add(folder);
  return folder;
}

export async function openPackageSource(
  input: string,
  issues: Diagnostic[],
): Promise<PackageSource | undefined> {
  const absolute = path.resolve(input);
  let size: number;
  try {
    const stat = await fs.stat(absolute);
    if (stat.isDirectory()) return { root: absolute, sourceType: 'directory' };
    if (!stat.isFile() || !input.endsWith('.mcf.zip')) throw new Error();
    size = stat.size;
  } catch {
    issues.push(diagnostic('MCF_PACKAGE_ENTRY_MISSING', input, 'Package does not exist.'));
    return;
  }
  try {
    if (size > 2 * ARCHIVE_LIMITS.totalBytes)
      throw new ZipError('The archive is too large.', 'MCF_ARCHIVE_LIMIT_EXCEEDED');
    const files = readZip(await fs.readFile(absolute), ARCHIVE_LIMITS);
    checkNames(files);
    if (!files.some((file) => file.name === 'manifest.yaml')) {
      issues.push(
        diagnostic('MCF_PACKAGE_ENTRY_MISSING', input, 'Archive root has no manifest.yaml.'),
      );
      return;
    }
    const root = await temporaryFolder();
    for (const file of files) {
      const target = path.join(root, ...file.name.split('/'));
      await fs.mkdir(file.directory ? target : path.dirname(target), { recursive: true });
      if (!file.directory) await fs.writeFile(target, file.data);
    }
    return { root, sourceType: 'archive' };
  } catch (error) {
    issues.push(
      diagnostic(
        error instanceof ZipError ? error.code : 'MCF_ARCHIVE_INVALID',
        input,
        (error as Error).message,
      ),
    );
    return;
  }
}
