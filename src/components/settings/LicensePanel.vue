<script setup lang="ts">
/**
 * Settings → License & credit. Shown only when infra has sighted Venapce, SurfStat,
 * or UNEXOS on this deployment. Plain FloMorphic stays free and unmetered; this
 * panel is for installs where product prepaid wallets apply.
 */
import { computed, onMounted, ref } from 'vue'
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

/** Paid-product credit UI, or licence key registration when infra has no id yet. */
const visible = computed(
  () => remote && store.fetchedOnce && (store.hasPaidProducts || store.needsLicenseRegistration),
)
const registrationOnly = computed(() => store.needsLicenseRegistration && !store.hasPaidProducts)
const panelTitle = computed(() =>
  store.needsLicenseRegistration && !store.licenceId ? 'Infra licence' : 'License & credit',
)
const getLicenceKeyHref = computed(
  () =>
    store.creditRequestUrl ||
    store.status?.issueUrl?.trim() ||
    store.status?.registerPage?.trim() ||
    '',
)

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

const licenseKey = ref('')
const registerBusy = ref(false)
const registerError = ref('')
const registerOk = ref(false)

async function submitLicenseKey() {
  registerError.value = ''
  registerOk.value = false
  const key = licenseKey.value.trim()
  if (!key) {
    registerError.value = 'Paste the licence key from inflowenger.com after Google sign-in.'
    return
  }
  registerBusy.value = true
  try {
    await licenseApi.register(key)
    licenseKey.value = ''
    registerOk.value = true
    await store.refresh()
  } catch (e) {
    registerError.value = e instanceof Error ? e.message : 'Registration failed.'
  } finally {
    registerBusy.value = false
  }
}
</script>

<template>
  <section v-if="visible" id="infra-license" class="card p-5">
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-sm font-semibold text-fg">{{ panelTitle }}</h2>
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
    <p v-if="registrationOnly" class="mb-4 mt-1 text-[13px] text-fg-muted">
      Link this FloMorphic install to Inflowenger licensing. After you sign in with Google on the licence
      service, paste the key here so infra can sync credit and product bindings.
    </p>
    <p v-else-if="store.hasPaidProducts" class="mb-4 mt-1 text-[13px] text-fg-muted">
      This install is bound to
      <span class="font-medium text-fg">{{ productLabels.join(', ') }}</span>.
      Finished processes draw from each product's prepaid credit; the free FloMorphic allowance is not charged.
    </p>

    <div v-if="store.hasPaidProducts" class="mb-4 flex flex-wrap items-center gap-2">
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

    <div
      v-if="store.needsLicenseRegistration"
      class="mb-4 rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-[13px] leading-snug"
    >
      <p class="font-medium text-fg">No licence registered on this infra yet</p>
      <p class="mt-1 text-fg-muted">
        Auto-registration could not reach the license server (common in restricted networks).
        Use <strong class="font-medium text-fg">{{ store.licenseActionLabel }}</strong> in the banner to sign in with
        Google and receive a licence key, then paste it below.
        <span v-if="store.status?.cluster" class="mt-1 block font-mono text-[11px] text-fg-subtle">
          Cluster: {{ store.status.cluster }}
        </span>
      </p>
    </div>

    <div v-if="store.needsLicenseRegistration" class="mb-4">
      <p class="mb-2 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Register licence key</p>
      <textarea
        v-model="licenseKey"
        rows="4"
        class="w-full rounded-lg border bg-surface-2 px-3 py-2 font-mono text-[12px] text-fg"
        placeholder="Paste the base64 licence key from inflowenger.com/license after Google sign-in"
        :disabled="registerBusy"
      />
      <p v-if="getLicenceKeyHref" class="mt-2 text-[12px] text-fg-muted">
        <a
          :href="getLicenceKeyHref"
          class="font-medium text-accent hover:underline"
          target="_blank"
          rel="noopener noreferrer"
        >
          Get your licence key
        </a>
        <span> — sign in with Google, then copy the key from inflowenger.com.</span>
      </p>
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="btn-primary text-[13px]"
          :disabled="registerBusy || !licenseKey.trim()"
          @click="submitLicenseKey()"
        >
          {{ registerBusy ? 'Registering…' : 'Register on this infra' }}
        </button>
      </div>
      <p v-if="registerOk" class="mt-2 text-[12px] text-success">Licence registered. Credit and sync will update on the next refresh.</p>
      <p v-if="registerError" class="mt-2 text-[12px] text-danger">{{ registerError }}</p>
    </div>

    <div v-if="store.licenceId" class="mb-4 rounded-lg border bg-surface-2 px-4 py-2.5">
      <p class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Licence</p>
      <p class="mt-0.5 break-all font-mono text-[12px] text-fg">{{ store.licenceId }}</p>
    </div>

    <ul v-if="store.hasPaidProducts && productWallets.length" class="space-y-2">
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
      v-else-if="store.hasPaidProducts && gate"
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
      v-if="store.creditRequestUrl && store.licenceId"
      :href="store.creditRequestUrl"
      class="mt-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-accent hover:underline"
      target="_blank"
      rel="noopener noreferrer"
    >
      <Icon name="external-link" :size="14" />
      {{ store.licenseActionLabel }}
    </a>
  </section>
</template>