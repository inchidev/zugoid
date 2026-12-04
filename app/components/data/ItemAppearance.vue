<script setup lang="ts">
import type { DataItem } from '~~/shared/data-items'

const props = defineProps<{ item: DataItem; writable: boolean; saveDraft: () => Promise<boolean> }>()
const emit = defineEmits<{ updated: [item: DataItem] }>()

const { api } = useApi()
const toast = useToast()
const open = ref(false)
const busy = ref(false)

async function setIcon(icon: string | null) {
  if (busy.value || !props.writable) return
  if (icon === props.item.icon) {
    open.value = false
    return
  }

  busy.value = true
  try {
    if (!(await props.saveDraft())) {
      open.value = false
      return
    }
    await nextTick()
    const result = await api<{ item: DataItem }>(`/api/items/${props.item.id}`, {
      method: 'PATCH',
      body: { version: props.item.version, icon },
    })
    emit('updated', result.item)
    open.value = false
  } catch (cause) {
    toast.add({ title: 'Could not update page icon', description: errorMessage(cause), color: 'error' })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="mb-2 flex items-center gap-2">
    <span v-if="item.icon" class="text-4xl">{{ item.icon }}</span>
    <UPopover v-if="writable" v-model:open="open" :content="{ align: 'start', sideOffset: 4 }">
      <UButton
        label="Icon"
        icon="i-ph-smiley"
        size="xs"
        color="neutral"
        variant="ghost"
        :loading="busy"
      />
      <template #content>
        <fieldset :disabled="busy" class="min-w-0" aria-label="Page icon">
          <EmojiPicker @select="setIcon">
            <template #actions>
              <UButton
                v-if="item.icon"
                label="Remove icon"
                icon="i-ph-x"
                size="xs"
                color="neutral"
                variant="ghost"
                class="ml-auto shrink-0"
                @click="setIcon(null)"
              />
            </template>
          </EmojiPicker>
        </fieldset>
      </template>
    </UPopover>
  </div>
</template>
