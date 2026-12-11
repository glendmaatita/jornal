import { useState } from "react"
import { useNavigate } from "@tanstack/react-router"

import { BrandMark } from "@/components/brand-mark"
import { PwaStatus } from "@/components/pwa-status"
import { useInstallPrompt } from "@/hooks/use-install-prompt"
import { loginWithGoogle, pb, pocketBaseConfigured } from "@/lib/pb"
import { resetPocketBaseSyncState } from "@/lib/pocketbase-sync"
import { setDataScope } from "@/lib/store"

export function LoginPage() {
  const navigate = useNavigate()
  const [error, setError] = useState("")
  const [pending, setPending] = useState(false)
  const { canInstall, isInstalled, isIos, install } = useInstallPrompt()

  async function handleGoogleLogin() {
    setError("")
    setPending(true)
    try {
      await loginWithGoogle()
      setDataScope(pb.authStore.record?.id)
      // Fresh hydration/sync cycle for this tenant.
      resetPocketBaseSyncState()
      let pendingRoute = ""
      try {
        pendingRoute = window.sessionStorage.getItem("jornal.pending-route") ?? ""
        window.sessionStorage.removeItem("jornal.pending-route")
      } catch { /* continue to the home route when storage is unavailable */ }
      let safePending = ""
      try {
        const parsed = new URL(pendingRoute, window.location.origin)
        if (parsed.origin === window.location.origin && pendingRoute.startsWith("/") && !pendingRoute.startsWith("//")) safePending = `${parsed.pathname}${parsed.search}${parsed.hash}`
      } catch { /* invalid intent is discarded */ }
      if (safePending) {
        window.location.assign(safePending)
      } else {
        await navigate({ to: "/" })
      }
    } catch {
      // Keep deployment details out of the user-facing flow; retain the
      // diagnostic for local debugging without exposing configuration names.
      console.error("Google login failed")
      setError(
        pocketBaseConfigured
          ? "Login Google gagal. Periksa koneksi lalu coba lagi."
          : "Login Google belum siap. Hubungi pengelola aplikasi.",
      )
    } finally {
      setPending(false)
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-[var(--background)] px-5 py-10">
      <div className="w-full max-w-[360px] text-center">
        <BrandMark className="mx-auto size-20" />
        <h1 className="type-h2 mt-5 text-[var(--main-dark)]">Selamat datang<br />di Jornal</h1>
        <p className="t16 mt-3">
          Catat uang masuk &amp; keluar bisnis. Masuk untuk sinkron antar perangkat.
        </p>

        <button
          type="button"
          onClick={() => void handleGoogleLogin()}
          disabled={pending}
          className="teofin-gradient mt-8 flex h-[50px] w-full items-center justify-center gap-3 rounded-[10px] px-4 text-[15px] font-semibold text-white shadow-[0_6px_18px_rgb(22_87_157/0.22)] transition-[filter] hover:brightness-[1.04] disabled:opacity-60"
        >
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-white">
            <GoogleIcon />
          </span>
          {pending ? "Membuka Google…" : "Masuk dengan Google"}
        </button>
        {error && <p className="mt-3 t14 text-red-600">{error}</p>}
        {canInstall && (
          <button
            type="button"
            onClick={() => void install()}
            className="mt-3 flex h-[50px] w-full items-center justify-center rounded-[10px] border border-[var(--border)] bg-white px-4 text-[15px] font-semibold text-[var(--main-dark)] transition-colors hover:bg-[var(--soft-blue)]"
          >
            Pasang aplikasi
          </button>
        )}
        {isIos && !isInstalled && !canInstall && (
          <details className="mt-3 rounded-[10px] border border-transparent bg-white px-4 py-3 text-left text-sm text-[var(--main-dark)] shadow-[0_1px_2px_rgb(27_29_77/0.04)]">
            <summary className="cursor-pointer font-semibold">Pasang Jornal di iPhone</summary>
            <p className="mt-2 t12">
              Buka menu Bagikan di Safari, lalu pilih “Tambahkan ke Layar Utama”.
            </p>
          </details>
        )}
      </div>
      <PwaStatus />
    </main>
  )
}


function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-5" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47a5.57 5.57 0 0 1-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09A11.99 11.99 0 0 0 12 24Z"
      />
      <path fill="#FBBC05" d="M5.27 14.29A7.2 7.2 0 0 1 4.89 12c0-.8.14-1.57.38-2.29V6.62H1.29a12 12 0 0 0 0 10.76l3.98-3.09Z" />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.69 1.29 6.62l3.98 3.09C6.22 6.86 8.87 4.75 12 4.75Z"
      />
    </svg>
  )
}
