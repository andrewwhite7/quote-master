import { inflateSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import config from '../../capacitor.config'

function decodePng(buf: Buffer) {
  let o = 8
  let width = 0
  let height = 0
  let colorType = 0
  const idat: Buffer[] = []
  while (o < buf.length) {
    const len = buf.readUInt32BE(o)
    const type = buf.subarray(o + 4, o + 8).toString('ascii')
    const data = buf.subarray(o + 8, o + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      colorType = data[9]
    } else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    o += 12 + len
  }
  const channels = ({ 2: 3, 6: 4 } as Record<number, number>)[colorType]
  if (!channels) throw new Error(`unsupported color type ${colorType}`)
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const out = Buffer.alloc(height * stride)
  let s = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[s++]
    const row = y * stride
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? out[row + i - channels] : 0
      const up = y > 0 ? out[row - stride + i] : 0
      const ul = y > 0 && i >= channels ? out[row - stride + i - channels] : 0
      const v = raw[s++]!
      let x = v
      if (filter === 1) x = (v + left) & 255
      else if (filter === 2) x = (v + up) & 255
      else if (filter === 3) x = (v + Math.floor((left + up) / 2)) & 255
      else if (filter === 4) {
        const p = left + up - ul
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - ul)
        const pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : ul
        x = (v + pred) & 255
      } else if (filter !== 0) throw new Error(`filter ${filter}`)
      out[row + i] = x
    }
  }
  return { width, height, colorType, channels, data: out }
}

const NAVY = [0x1b, 0x3a, 0x5c]

describe('native launcher art', () => {
  it('keeps the adaptive foreground inside the 66dp safe circle', () => {
    const size = 432
    const img = decodePng(readFileSync('android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png'))
    expect(img.width).toBe(size)
    expect(img.channels).toBe(4)
    const cx = (size - 1) / 2
    const radius = (66 / 108) * size / 2
    let worst = 0
    let opaque = 0
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4
        if (img.data[i + 3]! <= 16) continue
        opaque++
        worst = Math.max(worst, Math.hypot(x - cx, y - cx))
      }
    }
    expect(opaque).toBeGreaterThan(1000)
    expect(worst).toBeLessThanOrEqual(radius + 0.5)
  })

  it('uses an opaque navy iOS icon, plus dark and tinted slots', () => {
    const icon = decodePng(readFileSync('ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png'))
    expect(icon.width).toBe(1024)
    expect(icon.colorType).toBe(2)
    expect([...icon.data.subarray(0, 3)]).toEqual(NAVY)
    const catalog = readFileSync('ios/App/App/Assets.xcassets/AppIcon.appiconset/Contents.json', 'utf8')
    expect(catalog).toContain('AppIcon-dark.png')
    expect(catalog).toContain('"value" : "tinted"')
    const tinted = decodePng(readFileSync('ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-tinted.png'))
    expect(tinted.colorType).toBe(2)
    expect(tinted.data[0]).toBe(tinted.data[1])
    expect(tinted.data[1]).toBe(tinted.data[2])
  })

  it('splashes on navy and declares the Android 12 splash icon', () => {
    const splash = decodePng(readFileSync('ios/App/App/Assets.xcassets/Splash.imageset/splash-2732x2732.png'))
    expect([...splash.data.subarray(0, 3)]).toEqual(NAVY)
    const styles = readFileSync('android/app/src/main/res/values/styles.xml', 'utf8')
    expect(styles).toContain('windowSplashScreenBackground')
    expect(styles).toContain('windowSplashScreenAnimatedIcon')
    expect(styles).toContain('@drawable/splash_icon')
    const adaptive = readFileSync('android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml', 'utf8')
    expect(adaptive).toContain('monochrome')
    expect(readFileSync('android/app/src/main/res/values/ic_launcher_background.xml', 'utf8')).toContain('#1B3A5C')
    expect(readFileSync('android/app/src/main/res/values-night/colors.xml', 'utf8')).toContain('#1B3A5C')
  })
})

describe('status bar inset', () => {
  it('uses one inset: overlay on, iOS content inset never', () => {
    expect(config.ios?.contentInset).toBe('never')
    expect(config.plugins?.StatusBar).toMatchObject({
      overlaysWebView: true,
      style: 'LIGHT',
      backgroundColor: '#e8eef4',
    })
  })
})
