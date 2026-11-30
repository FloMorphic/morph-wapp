import { defineStore } from 'pinia'
import { licenseApi } from '@/api/license'
import type { LicenseGate, LicenseNotice } from '@/types/api'

const POLL_MS = 60_000

/** Infra license state for the global banner — gate plus the last notice. */
export const useLicenseStore = defineStore('license', {
  state: () => ({
    gate: null as LicenseGate | null,
    notice: null as LicenseNotice | null,
    loading: false,
    timer: null as ReturnType<typeof setInterval> | null,
  }),

  actions: {
    async refresh() {
      if (!licenseApi.isRemote()) {
        this.gate = null
        this.notice = null
        return
      }
      this.loading = true
      try {
        const [gate, notice] = await Promise.all([licenseApi.gate(), licenseApi.notice()])
        this.gate = gate
        this.notice = notice
      } catch {
        // Standalone misconfiguration or a backend without infra — leave prior state.
      } finally {
        this.loading = false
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