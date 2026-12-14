<script setup lang="ts">
/**
 * Settings → License & credit. Shown only when infra has sighted Venapce, SurfStat,
 * or UNEXOS on this deployment. Plain FloMorphic stays free and unmetered; this
 * panel is for installs where product prepaid wallets apply.
 */
import { computed, onMounted } from 'vue'
import Icon from '@/components/ui/Icon.vue'
import { formatProductLabel } from '@/lib/licenseProducts'
import { licenseApi } from '@/api/license'
import { useLicenseStore } from '@/stores/license'
import type { LicenseWalletState } from '@/types/api'

const store = useLicenseStore()
const remote = licenseApi.isRemote()

onMounted(() => {
  if (remote && !store.fetchedOnce) void store.refresh()
})

const visible = computed(() => remote && store.fetchedOnce && store.hasPaidProducts)

const gate = computed(() => store.gate)
const notice = computed(() => store.notice)

const productLabels = computed(() =>
  (gate.value?.products ?? []).map((p) => formatProductLabel(p)),
)

const productWallets = computed(() =>
  (gate.value?.wallets ?? []).filter((w) => w.prepaid || (w.product && w.product !== '')),
)

function walletLabel(w: LicenseWalletState): string {
  if (w.product) return formatProductLabel(w.product)
  return 'Product credit'
}

function fmt(n: number): string {
  return n.toLocaleString()
}

function expireLabel(ts?: number): string {
  if (!ts) return 'Prepaid — does not renew monthly'
  const d = new Date(ts * 1000)
  if (Number.isNaN(d.getTime())) return ''
  return `Window ends ${d.toLocaleString()}`
}

const noticeTone = computed(() => {
  const level = notice.value?.level
  if (level === 'error') return 'error'
  if (level === 'warn') return 'warning'
  return 'info'
})

const noticeBody = computed(() =>
  (notice.value?.message ?? '')
    .replace(/\s*(?:write in|Request credit):\s*https?:\/\/\S+/gi, '')
    .replace(/https?:\/\/\S+/g, '')
    .trim(),
)
</script>

<template>
  <section v-if="visible" class="card p-5">
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-sm font-semibold text-fg">License &amp; credit</h2>
      <button
        class="flex items-center gap-1 text-[12px] text-fg-muted transition-colors hover:text-fg disabled:opacity-50"
        :disabled="store.loading"
        title="Refresh license state from infra"
        @click="store.refresh()"
      >
        <Icon name="refresh" :size="13" :class="{ 'animate-spin': store.loading }" />
        Refresh
      </button>
    </div>
    <p class="mb-4 mt-1 text-[13px] text-fg-muted">
      This install is bound to
      <span class="font-medium text-fg">{{ productLabels.join(', ') }}</span>.
      Finished processes draw from each product's prepaid credit; the free FloMorphic allowance is not charged.
    </p>

    <div class="mb-4 flex flex-wrap items-center gap-2">
      <span
        class="rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
        :style="
          gate?.locked
            ? { background: 'var(--danger-soft)', color: 'var(--danger)' }
            : { background: 'var(--success-soft, var(--accent-soft))', color: 'var(--success, var(--accent))' }
        "
      >
        {{ gate?.locked ? 'Engines locked' : 'Engines available' }}
      </span>
      <span v-if="gate?.reason" class="text-[12px] text-fg-muted">{{ gate.reason }}</span>
    </div>

    <div v-if="store.licenceId" class="mb-4 rounded-lg border bg-surface-2 px-4 py-2.5">
      <p class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Licence</p>
      <p class="mt-0.5 break-all font-mono text-[12px] text-fg">{{ store.licenceId }}</p>
    </div>

    <ul v-if="productWallets.length" class="space-y-2">
      <li
        v-for="w in productWallets"
        :key="w.action"
        class="rounded-lg border px-4 py-3"
        :style="w.exhausted ? { borderColor: 'var(--danger-border, var(--line-strong))' } : {}"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="text-sm font-medium text-fg">{{ walletLabel(w) }}</span>
          <span
            v-if="w.exhausted"
            class="rounded-full bg-danger-soft px-2 py-0.5 text-[10px] font-semibold uppercase text-danger"
          >
            No credit left
          </span>
          <span
            v-else-if="w.metered && w.percent >= 80"
            class="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase text-amber-700 dark:text-amber-300"
          >
            Low credit
          </span>
        </div>
        <p class="mt-1 text-[13px] text-fg-muted">
          <span class="font-medium text-fg">{{ fmt(w.credit) }}</span>
          remaining of {{ fmt(w.budget) }}
          <span v-if="w.consumed > 0" class="text-fg-subtle">({{ fmt(w.consumed) }} used)</span>
        </p>
        <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2">
          <div
            class="h-full rounded-full transition-all"
            :class="w.exhausted ? 'bg-danger' : w.percent >= 80 ? 'bg-amber-500' : 'bg-accent'"
            :style="{ width: `${Math.min(100, w.percent)}%` }"
          />
        </div>
        <p class="mt-1.5 text-[11px] text-fg-subtle">{{ expireLabel(w.expire) }}</p>
      </li>
    </ul>

    <div
      v-else-if="gate"
      class="rounded-lg border bg-surface-2 px-4 py-3 text-[13px] text-fg-muted"
    >
      Binding wallet: {{ fmt(gate.credit) }} of {{ fmt(gate.budget) }} remaining
      <span v-if="gate.prepaid">(prepaid)</span>.
    </div>

    <div
      v-if="notice"
      class="mt-4 rounded-lg border px-4 py-3 text-[12px] leading-snug"
      :class="
        noticeTone === 'error'
          ? 'border-danger/30 bg-danger-soft text-danger'
          : noticeTone === 'warning'
            ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200'
            : 'border-accent/30 bg-accent-soft text-fg'
      "
    >
      <p class="font-medium">{{ notice.title || 'License notice' }}</p>
      <p class="mt-0.5 opacity-90">{{ noticeBody }}</p>
    </div>

    <a
      v-if="store.creditRequestUrl"
      :href="store.creditRequestUrl"
      class="mt-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-accent hover:underline"
      target="_blank"
      rel="noopener noreferrer"
    >
      <Icon name="external-link" :size="14" />
      Request more credit
    </a>
  </section>
</template>