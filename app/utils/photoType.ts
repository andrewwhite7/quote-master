// iPhone Safari and the Capacitor WKWebView often hand over a camera shot
// with an empty MIME type, or with image/jpg. The job-photos bucket only
// accepts jpeg/png/webp/heic/heif, so an empty type becomes
// application/octet-stream and the upload is refused. Sniff the bytes, then
// the file name, before the photo is queued.

const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])

const HEIF_BRANDS = new Set([
  'heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1', 'miaf',
])

export function normalizePhotoType(type: string | undefined): string {
  const mime = (type || '').toLowerCase().split(';')[0]!.trim()
  if (mime === 'image/jpg') return 'image/jpeg'
  return mime
}

export function photoTypeFromName(name: string | undefined): string {
  const ext = name?.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase()
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'png') return 'image/png'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'heic') return 'image/heic'
  if (ext === 'heif') return 'image/heif'
  return ''
}

export function photoTypeFromBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!).toLowerCase()
    if (brand === 'heif' || brand === 'mif1') return brand === 'heif' ? 'image/heif' : 'image/heic'
    if (HEIF_BRANDS.has(brand)) return brand.startsWith('hei') || brand.startsWith('hev') ? 'image/heic' : 'image/heif'
  }
  return ''
}

export const UNSUPPORTED_PHOTO = 'That file is an unsupported photo.'

/** True when the bytes are a JPEG, PNG, WebP, or HEIC/HEIF container. */
export function photoBytesAreImage(bytes: Uint8Array): boolean {
  return photoTypeFromBytes(bytes) !== ''
}

/**
 * MIME type the storage bucket will accept.
 * The bytes decide. A name or a declared type is not enough: random bytes
 * named .heic used to upload and sit as "Preview unavailable".
 * A real iPhone HEIC keeps its container header, so it still uploads even
 * when this browser cannot draw a preview.
 */
export async function photoContentType(file: Blob & { name?: string }): Promise<string> {
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer())
  } catch {
    throw new Error(UNSUPPORTED_PHOTO)
  }
  const sniffed = photoTypeFromBytes(bytes)
  if (sniffed && ALLOWED.has(sniffed)) return sniffed
  throw new Error(UNSUPPORTED_PHOTO)
}

/** Keep the original bytes; stamp a usable type when Safari left it blank. */
export async function typedPhotoFile(file: File): Promise<File> {
  const type = await photoContentType(file)
  if (file.type === type) return file
  return new File([file], file.name || 'photo', { type, lastModified: file.lastModified })
}
