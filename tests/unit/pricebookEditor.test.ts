import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { compileTemplate, parse } from '@vue/compiler-sfc'
import { renderToString } from '@vue/server-renderer'
import { createSSRApp, defineComponent, h } from 'vue'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('../../app/components/ItemEditor.vue', import.meta.url), 'utf8')
const template = parse(source).descriptor.template!.content
const compiled = compileTemplate({
  source: template,
  filename: 'ItemEditor.vue',
  id: 'pricebook-editor-test',
  ssr: true,
  cssVars: [],
  compilerOptions: { expressionPlugins: ['typescript'] },
})
const module = { exports: {} as { ssrRender: (...args: never[]) => void } }
const javascript = ts.transpile(compiled.code, { module: ts.ModuleKind.CommonJS })
new Function('require', 'exports', javascript)(createRequire(import.meta.url), module.exports)

async function renderEditor(manage: boolean, showMargins: boolean, variants: boolean) {
  const item = {
    name: 'Example', category: 'Parts', unit: 'each', description: '', warranty: '',
    price: 100, cost: 40,
    variants: variants ? [{ id: 'v1', name: 'Large', price: 100, cost: 40 }] : [],
  }
  const app = createSSRApp(defineComponent({
    setup: () => ({
      can: { manage }, state: { settings: { showMargins } }, d: item,
      isNew: false, categories: [], hasVariants: variants, valid: true,
      gm: () => 60, emit: () => {}, save: () => {}, remove: () => {}, addVariant: () => {},
    }),
    ssrRender: module.exports.ssrRender,
  }))
  app.component('UButton', defineComponent({
    setup: (_, { slots, attrs }) => () => h('button', attrs, slots.default?.()),
  }))
  return { html: await renderToString(app), item }
}

describe('pricebook editor cost visibility', () => {
  for (const variants of [false, true]) {
    it(`shows costs only to managers with margins enabled (variants: ${variants})`, async () => {
      for (const [manage, showMargins] of [[true, true], [true, false], [false, true], [false, false]]) {
        const { html, item } = await renderEditor(manage!, showMargins!, variants)
        const visible = manage && showMargins
        expect(html.includes(variants ? 'aria-label="Cost"' : 'Your cost')).toBe(visible)
        expect(html.includes(variants ? '60%' : '60% GM')).toBe(visible)
        expect(html.includes('Delete item')).toBe(manage)
        expect(item.cost).toBe(40)
        if (variants) expect(item.variants[0]!.cost).toBe(40)
      }
    })
  }
})
