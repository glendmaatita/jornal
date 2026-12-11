import { Suspense, lazy, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router"
import { useQueryClient } from "@tanstack/react-query"
import { ArrowLeftRight, BarChart3, BookOpen, Menu as MenuIcon, Download, FilePlus2, FileText, Home as HomeIcon, Plus, ReceiptText, RefreshCw, Search, UserPlus, X } from "lucide-react"

import { BrandMark } from "@/components/brand-mark"
import { Button } from "@/components/ui/button"
import { CompanySwitcher } from "@/components/company-switcher"
import { MoreMenu } from "@/components/more-menu"
import { PageLoading } from "@/components/loading-screen"
import { PwaStatus } from "@/components/pwa-status"
import { useInstallPrompt } from "@/hooks/use-install-prompt"
import { currentUser, logout, pb } from "@/lib/pb"
import { activeCompany } from "@/lib/companies"
import { hardReloadApp } from "@/lib/hard-reload"
import { resetPocketBaseSyncState } from "@/lib/pocketbase-sync"
import { disablePushNotifications } from "@/lib/push-client"
import { setDataScope, setTenantScope } from "@/lib/store"
import { cn } from "@/lib/utils"
import { useAuditBookView } from "@/lib/audit-book-view"

// Deferred below the first paint: PocketBase sync + recurring rules pull in
// the store/query/tax graph, which is not needed to render the shell.
const DeferredEffects = lazy(() =>
  import("@/components/deferred-effects").then((m) => ({ default: m.DeferredEffects })),
)
const AuditBookWorkspace = lazy(() => import("@/components/audit-book-workspace").then((module) => ({ default: module.AuditBookWorkspace })))

const tabs = [
  { to: "/", label: "Beranda", icon: HomeIcon, exact: true },
  { to: "/transactions", label: "Transaksi", icon: ReceiptText, exact: false },
  { to: "/invoices", label: "Invoice", icon: FileText, exact: false },
  { to: "/reports", label: "Laporan", icon: BarChart3, exact: false },
] as const

export function AppShell() {
  const { settingsQuery, auditMode } = useAuditBookView()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const { canInstall, install, isIos, isInstalled } = useInstallPrompt()
  const user = currentUser()
  const company = activeCompany()
  const entryRoute = pathname === "/add" || /\/transactions\/[^/]+\/edit$/.test(pathname) || /\/(invoices|customers)\/(new|[^/]+\/edit)$/.test(pathname)
  const sharedAuditRoute = ["/", "/transactions", "/insights", "/journal", "/reports", "/settings", "/accounts", "/tax", "/safe-to-spend", "/forecast", "/receivables", "/search"].includes(pathname) || /^\/transactions\/[^/]+$/.test(pathname)
  const authUserIdRef = useRef(pb.authStore.record?.id ?? null)
  const [privacy, setPrivacy] = useState(() => window.localStorage.getItem("jornal.privacy-mode") === "1")
  const [showIosInstall, setShowIosInstall] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  useEffect(() => {
    const onAuthChange = () => {
      // Switch the storage partition before queries can render after a login,
      // logout, or token refresh. This prevents a stale tenant's data from
      // briefly appearing while React invalidates the previous cache.
      const nextUserId = pb.authStore.record?.id ?? null
      setTenantScope(nextUserId)
      if (nextUserId !== authUserIdRef.current) {
        authUserIdRef.current = nextUserId
        resetPocketBaseSyncState()
        queryClient.cancelQueries()
        queryClient.clear()
      }
    }
    const unsubscribe = pb.authStore.onChange(onAuthChange)
    const onStorage = (event: StorageEvent) => {
      // PocketBase LocalAuthStore persists under pocketbase_auth. React to another
      // tab clearing or replacing that value before rendering its data.
      if (event.key === "pocketbase_auth" || event.key === null) onAuthChange()
    }
    window.addEventListener("storage", onStorage)
    return () => {
      unsubscribe()
      window.removeEventListener("storage", onStorage)
    }
  }, [queryClient])

  useEffect(() => {
    // Ask once per browser profile after login. Persistence is feature
    // detected; denial must not block the local-first app.
    if (!navigator.storage?.persist) return
    try {
      if (sessionStorage.getItem("jornal.storage-requested") === "1") return
      sessionStorage.setItem("jornal.storage-requested", "1")
    } catch {
      // Session storage can be disabled in private browsing; persistence is
      // still safe to request once for this render.
    }
    void navigator.storage.persist().catch(() => false)
  }, [])

  useEffect(() => { document.documentElement.classList.toggle("privacy-mode", privacy); window.localStorage.setItem("jornal.privacy-mode", privacy ? "1" : "0") }, [privacy])

  useEffect(() => {
    if (!company?.id || pathname.startsWith("/companies") || pathname === "/onboarding") return
    const url = new URL(window.location.href)
    if (url.searchParams.get("company") === company.id) return
    url.searchParams.set("company", company.id)
    window.history.replaceState(window.history.state, "", url)
  }, [company?.id, pathname])

  async function handleLogout() {
    await disablePushNotifications().catch(() => undefined)
    queryClient.cancelQueries()
    queryClient.clear()
    setDataScope("local")
    logout()
    resetPocketBaseSyncState()
    void navigate({ to: "/login", replace: true })
  }

  return (
    <div className="min-h-dvh pb-[calc(76px+env(safe-area-inset-bottom))]">
      <header className="sticky top-0 z-40 border-b border-[var(--hairline)] bg-[var(--background)]">
        <div className="mx-auto flex h-[50px] max-w-[600px] items-center justify-between px-5 lg:max-w-[1200px]">
          <div className="flex min-w-0 items-center gap-2">
          <Link to="/" className="flex shrink-0 items-center gap-2.5" aria-label="Jornal">
            <BrandMark className="size-8" />
            <span className="type-h4 hidden text-[var(--main-dark)] sm:inline">Jornal</span>
          </Link>
          <CompanySwitcher />
          </div>
          <div className="flex items-center gap-1">
            {canInstall && (
              <button
                type="button"
                onClick={() => void install()}
                aria-label="Pasang aplikasi"
                title="Pasang aplikasi"
                className="hidden size-9 place-items-center rounded-full text-[var(--link)] transition-colors hover:bg-white sm:grid"
              >
                <Download className="size-[18px]" aria-hidden="true" />
              </button>
            )}
            {isIos && !isInstalled && !canInstall && (
              <button
                type="button"
                onClick={() => setShowIosInstall(true)}
                aria-label="Pasang aplikasi"
                title="Pasang aplikasi"
                className="hidden size-9 place-items-center rounded-full text-[var(--link)] transition-colors hover:bg-white sm:grid"
              >
                <Download className="size-[18px]" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={() => { setRefreshing(true); void hardReloadApp() }}
              disabled={refreshing}
              aria-label="Muat ulang aplikasi"
              title="Muat ulang aplikasi"
              className="grid size-9 place-items-center rounded-full transition-colors hover:bg-white disabled:opacity-60"
            >
              <RefreshCw className={cn("size-[18px]", refreshing && "animate-spin")} aria-hidden="true" />
            </button>
            <button type="button" onClick={() => void navigate({ to: "/search" })} className={cn("grid size-9 place-items-center rounded-full transition-colors hover:bg-white", pathname === "/search" && "text-[var(--link)]")} aria-label="Cari"><Search className="size-[18px]" aria-hidden="true" /></button>
            <MoreMenu
              pathname={pathname}
              privacy={privacy}
              onTogglePrivacy={() => setPrivacy((value) => !value)}
              userEmail={user?.email ?? null}
              onLogout={() => void handleLogout()}
              onInstall={canInstall ? () => void install() : isIos && !isInstalled ? () => setShowIosInstall(true) : null}
            />
          </div>
        </div>
      </header>

      <DesktopNav pathname={pathname} />
      <main className="app-main mx-auto max-w-[600px] px-5 pt-5 lg:max-w-[1200px] lg:pl-[252px]">
        {auditMode && <p role="status" className="mb-4 rounded-[10px] border bg-secondary p-3 text-sm">Pembukuan audit aktif · hanya transaksi bertanda · saldo awal Rp0</p>}
        {company?.status === "ARCHIVED" && <p className="mb-4 rounded-[10px] border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="status">{company.name} diarsipkan. Data hanya dapat dilihat dan diekspor.</p>}
        <Suspense fallback={<PageLoading />}>
          {settingsQuery.isPending ? <PageLoading /> : settingsQuery.isError ? <p role="alert">Pengaturan pembukuan gagal dimuat. Muat ulang aplikasi.</p> : auditMode && !sharedAuditRoute && !pathname.startsWith("/companies") ? <AuditBookWorkspace key={`${company?.id}:${pathname}`} pathname={pathname} /> : entryRoute && company?.status === "ARCHIVED" ? <p role="status">Company arsip hanya dapat dilihat dan diekspor.</p> : <div key={`${company?.id}:${auditMode ? "audit" : "actual"}:${pathname}`} className="page-enter"><Outlet /></div>}
        </Suspense>
      </main>

      {!entryRoute && <BottomNav pathname={pathname} readOnly={company?.status === "ARCHIVED" || auditMode} auditMode={auditMode} />}
      <PwaStatus />
      {showIosInstall && <div className="fixed inset-0 z-50 grid place-items-end bg-black/40 p-4 sm:place-items-center" role="dialog" aria-modal="true" aria-label="Panduan memasang aplikasi"><div className="w-full max-w-sm rounded-[10px] bg-white p-5 shadow-2xl"><h2 className="text-lg font-bold">Pasang Jornal di iPhone/iPad</h2><ol className="mt-3 list-decimal space-y-2 pl-5 text-sm"><li>Ketuk tombol <strong>Bagikan</strong> di Safari.</li><li>Pilih <strong>Tambahkan ke Layar Utama</strong>.</li><li>Buka Jornal dari ikon baru sebelum mengaktifkan notifikasi.</li></ol><Button className="mt-4 w-full" onClick={() => setShowIosInstall(false)}>Mengerti</Button></div></div>}
      <Suspense fallback={null}>
        <DeferredEffects />
      </Suspense>
    </div>
  )
}

function BottomNav({ pathname, readOnly, auditMode }: { pathname: string; readOnly: boolean; auditMode: boolean }) {
  const [quickAddOpen, setQuickAddOpen] = useState(false)
  const firstActionRef = useRef<HTMLAnchorElement>(null)
  const isActive = (to: string, exact: boolean) => to === "/reports" ? ["/reports", "/insights", "/journal", "/forecast", "/safe-to-spend"].includes(pathname) : (exact ? pathname === to : pathname.startsWith(to))

  useEffect(() => {
    if (!quickAddOpen) return
    const frame = window.requestAnimationFrame(() => firstActionRef.current?.focus())
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setQuickAddOpen(false)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [quickAddOpen])

  return (
    <>
      <footer className="fixed inset-x-0 bottom-0 z-40 mx-auto max-w-[600px] rounded-t-[10px] bg-white pb-[env(safe-area-inset-bottom)] lg:hidden">
        <nav className="grid h-[68px] grid-cols-5 items-start pt-[10px] px-1">
          {tabs.slice(0, 2).map((tab) => (
            <TabLink key={tab.to} tab={tab} active={isActive(tab.to, tab.exact)} />
          ))}

          <div className="relative flex justify-center">
            {readOnly ? (
              <Link to="/settings" className="absolute -top-7 grid size-[52px] place-items-center rounded-full bg-secondary text-primary shadow-sm" aria-label={auditMode ? "Buka Pengaturan pembukuan audit" : "Company diarsipkan"}><BookOpen className="size-5" aria-hidden="true" /></Link>
            ) : (
              <button
                type="button"
                onClick={() => setQuickAddOpen(true)}
                className="teofin-gradient absolute -top-7 grid size-[52px] place-items-center rounded-full text-white shadow-[0_10px_24px_rgb(22_87_157/0.32)] transition-transform active:scale-95"
                aria-label="Buat baru"
                aria-haspopup="dialog"
                aria-expanded={quickAddOpen}
              >
                <Plus className="size-6" aria-hidden="true" />
              </button>
            )}
          </div>

          {tabs.slice(2).map((tab) => (
            <TabLink key={tab.to} tab={tab} active={isActive(tab.to, tab.exact)} />
          ))}
        </nav>
      </footer>

      {quickAddOpen && createPortal(
        <div className="fixed inset-0 z-50" role="presentation">
          <button type="button" className="absolute inset-0 bg-black/30" aria-label="Tutup pilihan buat baru" onClick={() => setQuickAddOpen(false)} />
          <section role="dialog" aria-modal="true" aria-labelledby="quick-add-title" className="absolute inset-x-4 bottom-[calc(80px+env(safe-area-inset-bottom))] mx-auto max-w-sm rounded-[10px] border border-[var(--hairline)] bg-white p-3 shadow-[0_16px_48px_rgb(27_29_77/0.22)]">
            <div className="mb-1 flex items-center justify-between px-2">
              <h2 id="quick-add-title" className="text-sm font-bold">Buat baru</h2>
              <button type="button" onClick={() => setQuickAddOpen(false)} aria-label="Tutup" className="grid size-8 place-items-center rounded-full hover:bg-[var(--background)]"><X className="size-4" aria-hidden="true" /></button>
            </div>
            <nav className="grid gap-1" aria-label="Pilihan buat baru">
              <Link ref={firstActionRef} to="/add" onClick={() => setQuickAddOpen(false)} className="flex items-center gap-3 rounded-[10px] px-3 py-2.5 hover:bg-[var(--background)]">
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[var(--soft-blue)] text-[var(--brand-blue)]"><ArrowLeftRight className="size-4" aria-hidden="true" /></span>
                <span><span className="block text-sm font-semibold">Aliran uang</span><span className="block text-xs text-muted-foreground">Uang masuk, keluar, transfer, atau piutang</span></span>
              </Link>
              <Link to="/invoices/new" search={{}} onClick={() => setQuickAddOpen(false)} className="flex items-center gap-3 rounded-[10px] px-3 py-2.5 hover:bg-[var(--background)]">
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[var(--soft-blue)] text-[var(--brand-blue)]"><FilePlus2 className="size-4" aria-hidden="true" /></span>
                <span><span className="block text-sm font-semibold">Invoice</span><span className="block text-xs text-muted-foreground">Buat tagihan baru</span></span>
              </Link>
              <Link to="/customers/new" onClick={() => setQuickAddOpen(false)} className="flex items-center gap-3 rounded-[10px] px-3 py-2.5 hover:bg-[var(--background)]">
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[var(--soft-blue)] text-[var(--brand-blue)]"><UserPlus className="size-4" aria-hidden="true" /></span>
                <span><span className="block text-sm font-semibold">Pelanggan</span><span className="block text-xs text-muted-foreground">Tambah data pelanggan</span></span>
              </Link>
            </nav>
          </section>
        </div>,
        document.body,
      )}
    </>
  )
}

function TabLink({
  tab,
  active,
}: {
  tab: { to: string; label: string; icon: typeof HomeIcon }
  active: boolean
}) {
  return (
    <Link
      to={tab.to}
      className="flex flex-col items-center gap-[7px] py-1"
      aria-current={active ? "page" : undefined}
    >
      <tab.icon
        className={cn("size-[20px]", active ? "text-[var(--link)]" : "text-[var(--body-text)]")}
        aria-hidden="true"
      />
      <span className={cn("text-[10px] font-semibold leading-none", active ? "text-[var(--link)]" : "text-[var(--body-text)]")}>
        {tab.label}
      </span>
    </Link>
  )
}

function DesktopNav({ pathname }: { pathname: string }) {
  return <aside className="fixed bottom-5 top-[70px] z-20 hidden w-[212px] rounded-[10px] border bg-white p-3 lg:block" style={{ left: "max(20px, calc((100vw - 1200px) / 2 + 20px))" }}><p className="px-3 pb-3 pt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Ruang kerja</p><nav className="space-y-1" aria-label="Navigasi utama desktop">{([...tabs, { to: "/journal", label: "Jurnal Umum", icon: BookOpen, exact: false }, { to: "/accounts", label: "Rekening", icon: ArrowLeftRight, exact: false }, { to: "/settings", label: "Pengaturan", icon: MenuIcon, exact: false }] as const).map((tab) => <Link key={tab.to} to={tab.to} aria-current={(pathname === tab.to || tab.to === "/reports" && ["/insights", "/forecast", "/safe-to-spend"].includes(pathname)) ? "page" : undefined} className={cn("flex items-center gap-3 rounded-[10px] px-3 py-3 text-sm font-medium", (pathname === tab.to || tab.to === "/reports" && ["/insights", "/forecast", "/safe-to-spend"].includes(pathname)) ? "teofin-gradient text-white" : "hover:bg-secondary")}><tab.icon className="size-4" aria-hidden="true" />{tab.label}</Link>)}</nav></aside>
}
