/**
 * A strict ZIP reader for `.mcf.zip` archives (Section 21). It refuses what could make two
 * readers see different content: names, sizes, checksums, and methods must agree between
 * the directory, the local headers, and the data.
 */
import { inflateRawSync } from 'node:zlib';

export interface ZipLimits {
  entries: number;
  entryBytes: number;
  totalBytes: number;
  ratio: number;
}
export interface ZipFile {
  name: string;
  directory: boolean;
  data: Uint8Array;
}
export class ZipError extends Error {
  constructor(
    message: string,
    readonly code = 'MCF_ARCHIVE_INVALID',
  ) {
    super(message);
  }
}

const NAME_BYTES = 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value;
});
function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

interface Entry {
  name: string;
  nameBytes: Buffer;
  flags: number;
  method: number;
  crc: number;
  compressed: number;
  size: number;
  offset: number;
}

/** Read a number of an extra field that the 32-bit field left out. */
function big(buffer: Buffer, offset: number): number {
  const value = Number(buffer.readBigUInt64LE(offset));
  if (!Number.isSafeInteger(value)) throw new ZipError('A ZIP64 number is too large.');
  return value;
}

/** Every file and folder of an archive, checked and expanded in memory. */
export function readZip(bytes: Uint8Array, limits: ZipLimits): ZipFile[] {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    return readEntries(file, readDirectory(file, limits), limits);
  } catch (error) {
    if (error instanceof ZipError) throw error;
    // A position outside the file, or damaged compressed data.
    throw new ZipError(`The archive is damaged: ${(error as Error).message}`);
  }
}

function endRecord(file: Buffer): number {
  const found: number[] = [];
  for (let at = file.length - 22; at >= 0 && at >= file.length - 22 - 0xffff; at--)
    if (
      file.readUInt32LE(at) === 0x06054b50 &&
      at + 22 + file.readUInt16LE(at + 20) === file.length
    )
      found.push(at);
  if (!found.length) throw new ZipError('The file is not a ZIP archive.');
  if (found.length > 1) throw new ZipError('The archive has two possible end records.');
  return found[0]!;
}

function readDirectory(file: Buffer, limits: ZipLimits): { entries: Entry[]; start: number } {
  let end = endRecord(file);
  let count = file.readUInt16LE(end + 10);
  let size = file.readUInt32LE(end + 12);
  let start = file.readUInt32LE(end + 16);
  if (
    file.readUInt16LE(end + 4) ||
    file.readUInt16LE(end + 6) ||
    file.readUInt16LE(end + 8) !== count
  )
    throw new ZipError('Archives in several parts are not supported.');
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) {
    const locator = end - 20;
    if (locator >= 0 && file.readUInt32LE(locator) === 0x07064b50) {
      end = big(file, locator + 8);
      if (file.readUInt32LE(end) !== 0x06064b50 || end + 12 + big(file, end + 4) !== locator)
        throw new ZipError('The ZIP64 end record is damaged.');
      count = big(file, end + 32);
      size = big(file, end + 40);
      start = big(file, end + 48);
    }
  }
  if (count > limits.entries)
    throw new ZipError(
      `The archive has ${count} entries; at most ${limits.entries} are allowed.`,
      'MCF_ARCHIVE_LIMIT_EXCEEDED',
    );
  if (start + size !== end) throw new ZipError('The archive directory is not where it should be.');
  const entries: Entry[] = [];
  let at = start;
  for (let index = 0; index < count; index++) {
    if (at + 46 > end || file.readUInt32LE(at) !== 0x02014b50)
      throw new ZipError('The archive directory is damaged.');
    const nameLength = file.readUInt16LE(at + 28);
    const extraLength = file.readUInt16LE(at + 30);
    const next = at + 46 + nameLength + extraLength + file.readUInt16LE(at + 32);
    if (next > end) throw new ZipError('The archive directory is damaged.');
    const nameBytes = file.subarray(at + 46, at + 46 + nameLength);
    if (nameLength > NAME_BYTES)
      throw new ZipError(
        `An entry name is longer than ${NAME_BYTES} bytes.`,
        'MCF_ARCHIVE_LIMIT_EXCEEDED',
      );
    let name: string;
    try {
      name = UTF8.decode(nameBytes);
    } catch {
      throw new ZipError('An entry name is not UTF-8.');
    }
    const entry: Entry = {
      name,
      nameBytes,
      flags: file.readUInt16LE(at + 8),
      method: file.readUInt16LE(at + 10),
      crc: file.readUInt32LE(at + 16),
      compressed: file.readUInt32LE(at + 20),
      size: file.readUInt32LE(at + 24),
      offset: file.readUInt32LE(at + 42),
    };
    // Encrypted, strongly encrypted, or with a masked header.
    if (entry.flags & 0x2041) throw new ZipError(`The entry "${name}" is encrypted.`);
    const kind = (file.readUInt32LE(at + 38) >>> 16) & 0o170000;
    if (kind && kind !== 0o100000 && kind !== 0o040000)
      throw new ZipError(`The entry "${name}" is a link or a special file.`);
    readExtra(entry, file.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength));
    if (entry.method !== 0 && entry.method !== 8)
      throw new ZipError(`The entry "${name}" has the unsupported method ${entry.method}.`);
    entries.push(entry);
    at = next;
  }
  if (at !== end) throw new ZipError('The archive directory holds more than its declared entries.');
  return { entries, start };
}

function readExtra(entry: Entry, extra: Buffer): void {
  let needsBig = [entry.size, entry.compressed, entry.offset].includes(0xffffffff);
  for (let at = 0; at + 4 <= extra.length;) {
    const id = extra.readUInt16LE(at);
    const field = extra.subarray(at + 4, at + 4 + extra.readUInt16LE(at + 2));
    at += 4 + field.length;
    if (id === 0x0001 && needsBig) {
      let next = 0;
      for (const name of ['size', 'compressed', 'offset'] as const)
        if (entry[name] === 0xffffffff) {
          entry[name] = big(field, next);
          next += 8;
        }
      needsBig = false;
    } else if (id === 0x9901) throw new ZipError(`The entry "${entry.name}" is encrypted.`);
    else if (id === 0x7075) throw new ZipError(`The entry "${entry.name}" has a second name.`);
    else if (
      // Unix fields that can hold the target of a link.
      (id === 0x000d && field.length > 12) ||
      (id === 0x756e && field.length > 14) ||
      (id === 0x756e && (field.readUInt16LE(4) & 0o170000) === 0o120000)
    )
      throw new ZipError(`The entry "${entry.name}" is a link.`);
  }
  if (needsBig) throw new ZipError(`The entry "${entry.name}" lacks its ZIP64 field.`);
}

function readEntries(
  file: Buffer,
  { entries, start }: { entries: Entry[]; start: number },
  limits: ZipLimits,
): ZipFile[] {
  let total = 0;
  for (const { name, size, compressed } of entries) {
    total += size;
    if (size > limits.entryBytes || total > limits.totalBytes || size > compressed * limits.ratio)
      throw new ZipError(
        `The entry "${name}" exceeds a resource limit.`,
        'MCF_ARCHIVE_LIMIT_EXCEEDED',
      );
  }
  const ends = new Map<Entry, number>();
  const files = entries.map((entry): ZipFile => {
    const { name, offset, method, compressed, size, crc } = entry;
    if (offset + 30 > start || file.readUInt32LE(offset) !== 0x04034b50)
      throw new ZipError(`The entry "${name}" has no local header.`);
    const flags = file.readUInt16LE(offset + 6);
    const nameEnd = offset + 30 + file.readUInt16LE(offset + 26);
    const from = nameEnd + file.readUInt16LE(offset + 28);
    let end = from + compressed;
    if (end > start) throw new ZipError(`The entry "${name}" does not fit into the archive.`);
    if (!file.subarray(offset + 30, nameEnd).equals(entry.nameBytes))
      throw new ZipError(`The entry "${name}" has another name in its local header.`);
    if (flags !== entry.flags || file.readUInt16LE(offset + 8) !== method)
      throw new ZipError(`The entry "${name}" has another method in its local header.`);
    const local = {
      crc: file.readUInt32LE(offset + 14),
      compressed: file.readUInt32LE(offset + 18),
      size: file.readUInt32LE(offset + 22),
    };
    const descriptor = !!(flags & 8);
    for (const key of ['crc', 'compressed', 'size'] as const)
      if (
        local[key] !== entry[key] &&
        !(descriptor && local[key] === 0) &&
        !(key !== 'crc' && local[key] === 0xffffffff)
      )
        throw new ZipError(`The entry "${name}" has another size or checksum in its local header.`);
    if (descriptor) end = descriptorEnd(file, entry, end, start);
    ends.set(entry, end);
    const directory = name.endsWith('/');
    if (directory && (size || compressed > 2))
      throw new ZipError(`The folder entry "${name}" has content.`);
    const packed = file.subarray(from, from + compressed);
    let data: Uint8Array = packed;
    if (method === 8) {
      const result = inflateRawSync(packed, {
        info: true,
        maxOutputLength: Math.max(1, size),
      } as never) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
      if (result.engine.bytesWritten !== compressed)
        throw new ZipError(`The entry "${name}" has bytes after its data.`);
      data = result.buffer;
    }
    if (data.length !== size || crc32(data) !== crc)
      throw new ZipError(`The entry "${name}" has another size or checksum than declared.`);
    return { name, directory, data };
  });
  const ordered = [...entries].sort((a, b) => a.offset - b.offset);
  ordered.forEach((entry, index) => {
    if (index && entry.offset < ends.get(ordered[index - 1]!)!)
      throw new ZipError(`The entry "${entry.name}" overlaps another one.`);
  });
  return files;
}

/** Where the data descriptor after `at` ends; it must repeat the values of the directory. */
function descriptorEnd(file: Buffer, entry: Entry, at: number, limit: number): number {
  for (const signature of [4, 0])
    for (const wide of [false, true]) {
      const end = at + signature + (wide ? 20 : 12);
      if (end > limit) continue;
      if (signature && file.readUInt32LE(at) !== 0x08074b50) continue;
      const number = (index: number) => {
        const position = at + signature + 4 + index * (wide ? 8 : 4);
        return wide ? Number(file.readBigUInt64LE(position)) : file.readUInt32LE(position);
      };
      if (
        file.readUInt32LE(at + signature) === entry.crc &&
        number(0) === entry.compressed &&
        number(1) === entry.size
      )
        return end;
    }
  throw new ZipError(`The entry "${entry.name}" has another size or checksum after its data.`);
}
