import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import yauzl, { type Entry, type ZipFile } from 'yauzl';
import type { Diagnostic } from './model.js';
import { diagnostic } from './yaml-profile.js';

export interface PackageSource {
  root: string;
  sourceType: 'directory' | 'archive';
}

const LIMITS = {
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

function openZip(file: string): Promise<ZipFile> {
  return new Promise((resolve, reject) =>
    yauzl.open(
      file,
      { lazyEntries: true, decodeStrings: true, validateEntrySizes: true },
      (error, zip) =>
        error || !zip ? reject(error ?? new Error('Unable to open ZIP.')) : resolve(zip),
    ),
  );
}

function stream(zip: ZipFile, entry: Entry): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) =>
    zip.openReadStream(entry, (error, value) =>
      error || !value ? reject(error ?? new Error('Unable to read ZIP entry.')) : resolve(value),
    ),
  );
}

function mode(entry: Entry): number {
  return (entry.externalFileAttributes >>> 16) & 0xffff;
}

export async function openPackageSource(
  input: string,
  issues: Diagnostic[],
): Promise<PackageSource | undefined> {
  const absolute = path.resolve(input);
  try {
    const stat = await fs.stat(absolute);
    if (stat.isDirectory()) return { root: absolute, sourceType: 'directory' };
    if (!stat.isFile() || !input.endsWith('.mcf.zip')) throw new Error();
  } catch {
    issues.push(diagnostic('MCF_PACKAGE_ENTRY_MISSING', input, 'Package does not exist.'));
    return;
  }
  const target = await fs.mkdtemp(path.join(os.tmpdir(), 'mcf-package-'));
  let zip: ZipFile;
  try {
    zip = await openZip(absolute);
  } catch (error) {
    const message = (error as Error).message;
    issues.push(
      diagnostic(
        /invalid relative path|\.\.|absolute path/i.test(message)
          ? 'MCF_PATH_TRAVERSAL'
          : 'MCF_ARCHIVE_INVALID',
        input,
        message,
      ),
    );
    return;
  }
  const names = new Set<string>();
  let count = 0;
  let total = 0;
  return await new Promise((resolve) => {
    let failed = false;
    const rejectEntry = (code: string, message: string) => {
      issues.push(diagnostic(code, input, message));
      failed = true;
      zip.close();
      resolve(undefined);
    };
    zip.on('error', (error) =>
      rejectEntry(
        /invalid relative path|\.\.|absolute path/i.test(error.message)
          ? 'MCF_PATH_TRAVERSAL'
          : 'MCF_ARCHIVE_INVALID',
        error.message,
      ),
    );
    zip.on('entry', async (entry) => {
      try {
        count++;
        const name = entry.fileName;
        if (!validPackagePath(name.replace(/\/$/, '')))
          return rejectEntry('MCF_PATH_TRAVERSAL', `Unsafe archive entry: ${name}`);
        if (names.has(name))
          return rejectEntry('MCF_ARCHIVE_INVALID', `Duplicate archive entry: ${name}`);
        names.add(name);
        const fileMode = mode(entry);
        const kind = fileMode & 0o170000;
        if (kind && kind !== 0o100000 && kind !== 0o040000)
          return rejectEntry('MCF_ARCHIVE_INVALID', `Special archive entry: ${name}`);
        total += entry.uncompressedSize;
        const ratio =
          entry.compressedSize === 0
            ? entry.uncompressedSize === 0
              ? 1
              : Infinity
            : entry.uncompressedSize / entry.compressedSize;
        if (
          count > LIMITS.entries ||
          entry.uncompressedSize > LIMITS.entryBytes ||
          total > LIMITS.totalBytes ||
          ratio > LIMITS.ratio
        )
          return rejectEntry(
            'MCF_ARCHIVE_LIMIT_EXCEEDED',
            `Archive resource limit exceeded by ${name}.`,
          );
        const destination = path.join(target, ...name.split('/'));
        if (name.endsWith('/')) await fs.mkdir(destination, { recursive: true });
        else {
          await fs.mkdir(path.dirname(destination), { recursive: true });
          const inputStream = await stream(zip, entry);
          const chunks: Buffer[] = [];
          for await (const chunk of inputStream) chunks.push(Buffer.from(chunk));
          const bytes = Buffer.concat(chunks);
          if (bytes.length !== entry.uncompressedSize)
            return rejectEntry('MCF_ARCHIVE_INVALID', `Expanded size mismatch for ${name}.`);
          await fs.writeFile(destination, bytes);
        }
        zip.readEntry();
      } catch (error) {
        rejectEntry('MCF_ARCHIVE_INVALID', (error as Error).message);
      }
    });
    zip.on('end', async () => {
      if (failed) return;
      if (!names.has('manifest.yaml')) {
        issues.push(
          diagnostic('MCF_PACKAGE_ENTRY_MISSING', input, 'Archive root has no manifest.yaml.'),
        );
        resolve(undefined);
      } else resolve({ root: target, sourceType: 'archive' });
    });
    zip.readEntry();
  });
}
