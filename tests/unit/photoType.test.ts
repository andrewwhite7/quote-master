import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { UNSUPPORTED_PHOTO, photoContentType, photoTypeFromBytes, photoTypeFromName, typedPhotoFile } from '../../app/utils/photoType'

const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const heic = Uint8Array.from([
  0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0,
])

describe('photo MIME for iPhone Safari (#70)', () => {
  it('reads JPEG, PNG and HEIC magic bytes', () => {
    expect(photoTypeFromBytes(jpeg)).toBe('image/jpeg')
    expect(photoTypeFromBytes(png)).toBe('image/png')
    expect(photoTypeFromBytes(heic)).toBe('image/heic')
  })

  it('maps iPhone file names when the type is blank', () => {
    expect(photoTypeFromName('IMG_1234.HEIC')).toBe('image/heic')
    expect(photoTypeFromName('door.JPG')).toBe('image/jpeg')
  })

  it('does not keep an empty Safari type that storage would refuse', async () => {
    const file = new File([png], 'IMG_0001.PNG', { type: '' })
    expect(await photoContentType(file)).toBe('image/png')
    const typed = await typedPhotoFile(file)
    expect(typed.type).toBe('image/png')
    expect(await typed.arrayBuffer()).toEqual(await file.arrayBuffer())
  })

  it('keeps a declared HEIC type from the photo library', async () => {
    const file = new File([heic], 'IMG_0002.HEIC', { type: 'image/heic' })
    expect(await photoContentType(file)).toBe('image/heic')
  })

  it('rejects random bytes even when the file is named .heic', async () => {
    const file = new File([Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])], 'door.heic', { type: 'image/heic' })
    await expect(photoContentType(file)).rejects.toThrow(UNSUPPORTED_PHOTO)
    await expect(typedPhotoFile(file)).rejects.toThrow(/unsupported photo/)
  })

  it('still accepts a real HEIC container the browser may not preview', async () => {
    const file = new File([heic], 'IMG_0003.HEIC', { type: '' })
    expect(await photoContentType(file)).toBe('image/heic')
  })

  it('accepts a HEIC file with a full image payload, not only a container header', async () => {
    const bytes = new Uint8Array(readFileSync('tests/fixtures/photos/sample.heic'))
    expect(bytes.byteLength).toBeGreaterThan(1000)
    expect(photoTypeFromBytes(bytes.subarray(0, 16))).toBe('image/heic')
    const file = new File([bytes], 'IMG_1042.HEIC', { type: '' })
    expect(await photoContentType(file)).toBe('image/heic')
    const typed = await typedPhotoFile(file)
    expect(typed.type).toBe('image/heic')
    expect(new Uint8Array(await typed.arrayBuffer())).toEqual(bytes)
  })
})
