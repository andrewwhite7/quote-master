import { describe, expect, it } from 'vitest'
import { photoContentType, photoTypeFromBytes, photoTypeFromName, typedPhotoFile } from '../../app/utils/photoType'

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

  it('does not upload an unknown file as application/octet-stream', async () => {
    const file = new File([Uint8Array.from([0, 1, 2, 3])], 'photo', { type: 'application/octet-stream' })
    expect(await photoContentType(file)).toBe('image/jpeg')
  })
})
