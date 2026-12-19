import { defineStore } from 'pinia'
import { licenseApi } from '@/api/license'
import { gateHasPaidProducts } from '@/lib/licenseProducts'
import type { LicenseGate, LicenseNotice, LicenseStatus } from '@/types/api'

const POLL_MS = 60_000

function withCluster(urlStr: string, cluster: string): string {
  if (!urlStr || !cluster) return urlStr
  try {
    const url = new URL(urlStr)
    if (!url.searchParams.has('cluster')) url.searchParams.set('cluster', cluster)
    return url.toString()
  } catch {
    return urlStr
  }
}

function buildLicenseActionUrl(
  gate: LicenseGate | null,
  status: LicenseStatus | null,
  licenceId: string,
  noticeCluster?: string,
): string {
  const cluster = status?.cluster?.trim() || noticeCluster?.trim() || ''
  if (licenceId) {
    const base = gate?.upgrade?.trim()
    if (!base) return ''
    try {
      const url = new URL(base)
      url.searchParams.set('lcId', licenceId)
      const products = gate?.products
      if (products?.length === 1) url.searchParams.set('product', products[0])
      if (cluster) url.searchParams.set('cluster', cluster)
      if (gate?.credit != null) url.searchParams.set('credit', String(gate.credit))
      if (gate?.budget != null) url.searchParams.set('budget', String(gate.budget))
      return url.toString()
    } catch {
      return base
    }
  }
  const issue = status?.issueUrl?.trim()
  if (issue) return withCluster(issue, cluster)
  const register = status?.registerPage?.trim()
  if (register) return withCluster(register, cluster)
  return withCluster(gate?.upgrade?.trim() || '', cluster)
}

/** Infra license state for the global banner — gate plus the last notice. */
export const useLicenseStore = defineStore('license', {
  state: () => ({
    gate: null as LicenseGate | null,
    notice: null as LicenseNotice | null,
    licenceId: '' as string,
    status: null as LicenseStatus | null,
    loading: false,
    fetchedOnce: false,
    timer: null as ReturnType<typeof setInterval> | null,
  }),

  getters: {
    hasPaidProducts: (state) => gateHasPaidProducts(state.gate),
    needsLicenseRegistration: (state) =>
      Boolean(state.gate && gateHasPaidProducts(state.gate) && !state.licenceId?.trim()),
    creditRequestUrl: (state) =>
      buildLicenseActionUrl(
        state.gate,
        state.status,
        state.licenceId?.trim() || '',
        state.notice?.cluster,
      ),
    licenseActionLabel: (state): string =>
      state.licenceId?.trim() ? 'Request more credit' : 'Get a license',
  },

  actions: {
    async refresh() {
      if (!licenseApi.isRemote()) {
        this.gate = null
        this.notice = null
        this.licenceId = ''
        this.status = null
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
        this.status = status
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