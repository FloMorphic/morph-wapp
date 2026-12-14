import { defineStore } from 'pinia'
import { licenseApi } from '@/api/license'
import { gateHasPaidProducts } from '@/lib/licenseProducts'
import type { LicenseGate, LicenseNotice, LicenseStatus } from '@/types/api'

const POLL_MS = 60_000

function buildCreditRequestUrl(gate: LicenseGate | null, licenceId: string): string {
  const base = gate?.upgrade?.trim()
  if (!base) return ''
  try {
    const url = new URL(base)
    if (licenceId) url.searchParams.set('lcId', licenceId)
    const products = gate?.products
    if (products?.length === 1) url.searchParams.set('product', products[0])
    return url.toString()
  } catch {
    return base
  }
}

/** Infra license state for the global banner — gate plus the last notice. */
export const useLicenseStore = defineStore('license', {
  state: () => ({
    gate: null as LicenseGate | null,
    notice: null as LicenseNotice | null,
    licenceId: '' as string,
    loading: false,
    fetchedOnce: false,
    timer: null as ReturnType<typeof setInterval> | null,
  }),

  getters: {
    hasPaidProducts: (state) => gateHasPaidProducts(state.gate),
    creditRequestUrl: (state) => buildCreditRequestUrl(state.gate, state.licenceId),
  },

  actions: {
    async refresh() {
      if (!licenseApi.isRemote()) {
        this.gate = null
        this.notice = null
        this.licenceId = ''
        this.fetchedOnce = true
        return
      }
      this.loading = true
      try {
        const [gate, notice, status] = await Promise.all([
          licenseApi.gate(),
          licenseApi.notice(),
          licenseApi.status().catch(() => null as LicenseStatus | null),
        ])
        this.gate = gate
        this.notice = notice
        this.licenceId = status?.licenceId?.trim() || ''
      } catch {
        // Standalone misconfiguration or a backend without infra — leave prior state.
      } finally {
        this.loading = false
        this.fetchedOnce = true
      }
    },

    startPolling() {
      void this.refresh()
      if (this.timer != null || !licenseApi.isRemote()) return
      this.timer = setInterval(() => void this.refresh(), POLL_MS)
    },

    stopPolling() {
      if (this.timer != null) {
        clearInterval(this.timer)
        this.timer = null
      }
    },
  },
})