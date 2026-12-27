// @vitest-environment happy-dom
import { computed, createApp, nextTick, onMounted, reactive, ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import TeamPage from '../../app/pages/team.vue'

const members = [
  { user_id: 'owner-1', email: 'owner@example.com', display_name: 'Owner', role: 'owner', active: true },
  { user_id: 'tech-1', email: 'mike@example.com', display_name: 'Mike', role: 'tech', active: true },
]

let app: ReturnType<typeof createApp> | undefined

function mountTeam(api: (...args: unknown[]) => Promise<unknown>) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: members, error: null }).then(resolve),
  }
  for (const [key, value] of Object.entries({
    ref, computed, reactive, onMounted,
    useSupabaseClient: () => ({ from: () => chain }),
    useSession: () => ({
      session: { member: { userId: 'owner-1', orgId: 'org-1', orgName: 'UI Co', role: 'owner', email: 'owner@example.com', displayName: 'Owner' } },
      can: { manage: true },
    }),
    useApi: () => api,
  })) vi.stubGlobal(key, value)

  const host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(TeamPage)
  app.component('UButton', { inheritAttrs: false, template: '<button v-bind="$attrs"><slot /></button>' })
  app.component('UAlert', { props: ['title'], template: '<div role="alert">{{ title }}</div>' })
  app.component('UFormField', { template: '<label><slot /></label>' })
  app.component('UInput', {
    props: ['modelValue'],
    emits: ['update:modelValue'],
    template: '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)">',
  })
  app.component('UBadge', { template: '<span><slot /></span>' })
  app.component('UIcon', { template: '<span />' })
  app.mount(host)
  return host
}

afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

it('keeps a duplicate-invite 409 inside the Add modal and clears it on close', async () => {
  const host = mountTeam(async () => {
    throw new Error('mike@example.com is already on the team')
  })
  await nextTick()
  await nextTick()

  const add = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Add'))
  expect(add).toBeTruthy()
  add!.click()
  await nextTick()

  const email = host.querySelector('input[placeholder="mike@email.com"]') as HTMLInputElement
  email.value = 'mike@example.com'
  email.dispatchEvent(new Event('input'))
  await nextTick()

  const form = host.querySelector('form')!
  form.dispatchEvent(new Event('submit'))
  await nextTick()
  await nextTick()

  const alerts = [...host.querySelectorAll('[role="alert"]')].map((el) => el.textContent)
  expect(alerts).toEqual(['mike@example.com is already on the team'])
  expect(host.querySelector('.page')?.textContent).not.toContain('already on the team')

  const close = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Close')
  close!.click()
  await nextTick()
  expect(host.textContent).not.toContain('already on the team')

  const mike = [...host.querySelectorAll('button.list-row')].find((b) => b.textContent?.includes('Mike'))
  mike!.click()
  await nextTick()
  expect(host.textContent).toContain('Mike')
  expect(host.textContent).not.toContain('already on the team')
})
