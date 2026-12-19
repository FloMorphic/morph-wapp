<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import Icon from '@/components/ui/Icon.vue'
import { useLicenseStore } from '@/stores/license'

const store = useLicenseStore()
const dismissed = ref(false)

onMounted(() => store.startPolling())
onUnmounted(() => store.stopPolling())

const notice = computed(() => store.notice)
const gate = computed(() => store.gate)

const show = computed(() => !dismissed.value && notice.value != null)

const tone = computed(() => {
  const level = notice.value?.level
  if (level === 'error') return 'error'
  if (level === 'warn') return 'warning'
  return 'info'
})

const title = computed(() => notice.value?.title?.trim() || 'License')

// The credit page is the Request more credit link. A notice that still carries
// the address inline would show that query string as text beside the link.
const message = computed(() =>
  (notice.value?.message ?? '')
    .replace(/\s*(?:write in|Request credit):\s*https?:\/\/\S+/gi, '')
    .replace(/https?:\/\/\S+/g, '')
    .trim(),
)

const creditHref = computed(() => store.creditRequestUrl)

watch(
  () => notice.value?.created_at,
  () => {
    dismissed.value = false
  },
)
</script>

<template>
  <div
    v-if="show"
    class="shrink-0 border-b px-4 py-2 text-[12px]"
    :class="
      tone === 'error'
        ? 'border-danger/30 bg-danger-soft text-danger'
        : tone === 'warning'
          ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
          : 'border-accent/30 bg-accent-soft text-fg'
    "
  >
    <div class="mx-auto flex max-w-5xl items-start gap-2">
      <Icon
        :name="tone === 'error' ? 'alert-triangle' : 'info'"
        :size="14"
        class="mt-0.5 shrink-0"
      />
      <div class="min-w-0 flex-1 leading-snug">
        <p class="font-medium">{{ title }}</p>
        <p class="opacity-90">{{ message }}</p>
        <a
          v-if="creditHref"
          :href="creditHref"
          class="mt-1 inline-block font-medium underline underline-offset-2"
          target="_blank"
          rel="noopener noreferrer"
        >
          {{ store.licenseActionLabel }}
        </a>
      </div>
      <button
        type="button"
        class="shrink-0 rounded-md p-1 hover:bg-black/5 dark:hover:bg-white/10"
        title="Dismiss"
        @click="dismissed = true"
      >
        <Icon name="x" :size="13" />
      </button>
    </div>
  </div>
</template>