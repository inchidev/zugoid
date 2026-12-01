// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import Authorize from '../../app/pages/mcp/authorize.vue'
import type { McpConsentDTO } from '../../shared/mcp'

const member = { id: 'fixture-member-id', kind: 'human' as const, displayName: 'Member one', avatarR2Key: null }
const wrappers: VueWrapper[] = []

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  vi.unstubAllGlobals()
})

async function page(subjects: McpConsentDTO['subjects']) {
  const consent: McpConsentDTO = {
    clientId: 'fixture-client', clientName: 'Test client', redirectUri: 'https://client.example/callback',
    scopes: ['tasks:read'], offlineAccess: true, subjects,
  }
  const api = vi.fn().mockResolvedValueOnce(consent).mockRejectedValue(new Error('Fixture stops before redirect'))
  for (const [key, value] of Object.entries({
    computed, onMounted, ref, shallowRef, watch, definePageMeta: vi.fn(), useHead: vi.fn(),
    useRoute: () => ({ fullPath: '/mcp/authorize?fixture' }), useSessionStore: () => ({ user: member }),
    useApi: () => ({ api }), errorMessage: String,
  })) vi.stubGlobal(key, value)
  const wrapper = mount(Authorize, { global: { stubs: {
    UIcon: true,
    UFormField: { template: '<div><slot /></div>' },
    USelect: {
      props: ['modelValue', 'items'],
      emits: ['update:modelValue'],
      template: `<select :value="modelValue" @change="$emit('update:modelValue', $event.target.value)">
        <option v-for="item in items" :value="item.value">{{ item.label }}</option>
      </select>`,
    },
    UCheckbox: { props: ['label', 'modelValue', 'disabled'], template: '<label><input type="checkbox" :checked="modelValue" :disabled="disabled" />{{ label }}</label>' },
    UAlert: { props: ['title', 'description'], template: '<p>{{ title }} {{ description }}</p>' },
    UButton: { props: ['label', 'disabled'], template: '<button :disabled="disabled">{{ label }}</button>' },
  } } })
  wrappers.push(wrapper)
  await flushPromises()
  return { wrapper, api }
}

it('shows the signed-in member by name and explains why consent is blocked when there are no eligible subjects', async () => {
  const { wrapper, api } = await page([])
  expect(wrapper.text()).toContain(member.displayName)
  expect(wrapper.text()).toContain('Connect MCP clients')
  expect(wrapper.find('select').exists()).toBe(false)
  expect(wrapper.find('fieldset').exists()).toBe(false)
  expect(wrapper.findAll('button').map(button => button.text())).toEqual(['Deny'])

  await wrapper.get('button').trigger('click')
  expect(api).toHaveBeenLastCalledWith('/api/mcp/consent', expect.objectContaining({
    method: 'POST', body: expect.objectContaining({ accept: false }),
  }))
})

it('shows a single eligible Member by name and approves only permitted requested scopes', async () => {
  const { wrapper, api } = await page([{ ...member, scopes: ['tasks:read', 'messages:read'] }])
  expect(wrapper.text()).toContain(member.displayName)
  expect(wrapper.find('select').exists()).toBe(false)
  expect(wrapper.get('input').element.checked).toBe(true)
  await wrapper.get('button:last-child').trigger('click')
  expect(api).toHaveBeenLastCalledWith('/api/mcp/consent', expect.objectContaining({
    method: 'POST', body: expect.objectContaining({ accept: true, subjectId: member.id, scopes: ['tasks:read'] }),
  }))
})

it('defaults to the signed-in Member and updates allowed scopes when selecting an Agent', async () => {
  const { wrapper } = await page([
    { ...member, id: 'fixture-agent-id', kind: 'agent', displayName: 'Agent one', scopes: ['messages:read'] },
    { ...member, scopes: ['tasks:read'] },
  ])
  expect(wrapper.get('select').element.value).toBe(member.id)
  expect(wrapper.get('input').element.checked).toBe(true)
  await wrapper.get('select').setValue('fixture-agent-id')
  expect(wrapper.get('input').element.checked).toBe(false)
  expect(wrapper.get('input').element.disabled).toBe(true)
  expect(wrapper.get('button:last-child').element.disabled).toBe(true)
})
