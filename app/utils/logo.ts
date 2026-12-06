import type { SupabaseClient } from '@supabase/supabase-js'

// Company logo: shrunk on the device to a PNG of at most 512px (keeps any
// transparency; Safari can't encode WebP), then uploaded to the public
// 'logos' bucket under the company's folder with a new name each time, so no
// cache keeps showing an old logo. The bucket only accepts PNG/JPEG/WebP up
// to 1 MB, and only from the company's owners/admins.

const MAX = 512
export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp']

export async function shrinkLogo(file: Blob): Promise<Blob> {
  const img = await createImageBitmap(file)
  const scale = Math.min(1, MAX / Math.max(img.width, img.height))
  const w = Math.max(1, Math.round(img.width * scale))
  const h = Math.max(1, Math.round(img.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  canvas.getContext('2d')!.drawImage(img, 0, 0, w, h)
  img.close()
  return await new Promise((resolve, reject) => canvas.toBlob((b) => b ? resolve(b) : reject(new Error('Couldn’t read that image.')), 'image/png'))
}

export async function uploadLogo(db: SupabaseClient, orgId: string, file: File): Promise<string> {
  if (!LOGO_TYPES.includes(file.type)) throw new Error('Choose a PNG, JPEG or WebP image.')
  const png = await shrinkLogo(file)
  if (png.size > 1024 * 1024) throw new Error('That image is too detailed to use as a logo. Try a simpler one.')
  const path = `${orgId}/logo-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.png`
  const { error } = await db.storage.from('logos').upload(path, png, { contentType: 'image/png', cacheControl: '31536000' })
  if (error) throw new Error(navigator.onLine ? 'The logo didn’t upload. Try again.' : 'You’re offline. Connect to upload a logo.')
  return db.storage.from('logos').getPublicUrl(path).data.publicUrl
}

/** Remove an old logo file (best effort: a leftover file is harmless). */
export async function removeLogo(db: SupabaseClient, url: string | undefined) {
  const path = url?.split('/storage/v1/object/public/logos/')[1]
  if (path) await db.storage.from('logos').remove([path]).then(() => {}, () => {})
}
