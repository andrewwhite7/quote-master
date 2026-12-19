import { crc32 } from 'node:zlib'

// ZIP of stored (uncompressed) files. CSV text does not gain much from
// deflate, and a stored archive needs no extra dependency to write or read.

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const END = 0x06054b50
const UTF8_FLAG = 0x0800

function u16(n: number): Buffer {
  const buf = Buffer.alloc(2)
  buf.writeUInt16LE(n & 0xffff, 0)
  return buf
}

function u32(n: number): Buffer {
  const buf = Buffer.alloc(4)
  buf.writeUInt32LE(n >>> 0, 0)
  return buf
}

function dosTime(at: Date): { time: number, date: number } {
  const year = Math.min(2107, Math.max(1980, at.getUTCFullYear()))
  const time = (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2)
  const date = ((year - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate()
  return { time, date }
}

function fileBytes(value: Uint8Array | string): Buffer {
  return typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value)
}

/** Build a ZIP. Names are the CSV file names we choose, never request input. */
export function zipStored(files: Record<string, Uint8Array | string>, at = new Date()): Uint8Array {
  const names = Object.keys(files).sort()
  for (const name of names) {
    if (!name || name.length > 200 || /[\\/\0]/.test(name) || name.includes('..')) {
      throw new Error('Invalid export file name')
    }
  }
  const stamp = dosTime(at)
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const name of names) {
    const data = fileBytes(files[name]!)
    const nameBuf = Buffer.from(name, 'utf8')
    const sum = crc32(data) >>> 0
    const local = Buffer.concat([
      u32(LOCAL), u16(20), u16(UTF8_FLAG), u16(0), u16(stamp.time), u16(stamp.date),
      u32(sum), u32(data.length), u32(data.length), u16(nameBuf.length), u16(0),
      nameBuf, data,
    ])
    const central = Buffer.concat([
      u32(CENTRAL), u16(0x0314), u16(20), u16(UTF8_FLAG), u16(0), u16(stamp.time), u16(stamp.date),
      u32(sum), u32(data.length), u32(data.length), u16(nameBuf.length), u16(0), u16(0),
      u16(0), u16(0), u32(0), u32(offset),
      nameBuf,
    ])
    locals.push(local)
    centrals.push(central)
    offset += local.length
  }
  const centralBuf = Buffer.concat(centrals)
  const end = Buffer.concat([
    u32(END), u16(0), u16(0), u16(names.length), u16(names.length),
    u32(centralBuf.length), u32(offset), u16(0),
  ])
  return Buffer.concat([...locals, centralBuf, end])
}

/** Read a ZIP this module wrote (stored entries only). */
export function unzipStored(bytes: Uint8Array): Record<string, string> {
  const buf = Buffer.from(bytes)
  const out: Record<string, string> = {}
  let pos = 0
  while (pos + 4 <= buf.length) {
    const sig = buf.readUInt32LE(pos)
    if (sig === CENTRAL || sig === END) break
    if (sig !== LOCAL) throw new Error('Not a zip file')
    const method = buf.readUInt16LE(pos + 8)
    if (method !== 0) throw new Error('Compressed zip entries are not supported')
    const sum = buf.readUInt32LE(pos + 14)
    const size = buf.readUInt32LE(pos + 18)
    const nameLen = buf.readUInt16LE(pos + 26)
    const extraLen = buf.readUInt16LE(pos + 28)
    const nameStart = pos + 30
    const name = buf.subarray(nameStart, nameStart + nameLen).toString('utf8')
    const dataStart = nameStart + nameLen + extraLen
    const data = buf.subarray(dataStart, dataStart + size)
    if ((crc32(data) >>> 0) !== sum) throw new Error('Zip checksum failed')
    out[name] = data.toString('utf8')
    pos = dataStart + size
  }
  return out
}
