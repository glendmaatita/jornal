import { useEffect, useState } from "react"
import { Download, RefreshCw, X } from "lucide-react"
import { useRegisterSW } from "virtual:pwa-register/react"

import { Button } from "@/components/ui/button"
import { AppLoadingScreen } from "@/components/loading-screen"
import { CLIENT_UPDATE_REQUIRED_EVENT } from "@/lib/pocketbase-sync"
import { STORAGE_WARNING_EVENT } from "@/lib/store"
import { hardReloadApp } from "@/lib/hard-reload"

export function PwaStatus() {
  const { needRefresh: [needRefresh, setNeedRefresh] } = useRegisterSW()
  const [dismissed, setDismissed] = useState(false)
  const [storageWarning, setStorageWarning] = useState(false)
  const [clientUpdateRequired, setClientUpdateRequired] = useState(false)
  const [isUpdating, setIsUpdating] = useState(false)
  const [updateFailed, setUpdateFailed] = useState(false)

  useEffect(() => {
    const onStorageWarning = () => { setStorageWarning(true); setDismissed(false) }
    const onUpdateRequired = () => { setClientUpdateRequired(true); setDismissed(false) }
    window.addEventListener(STORAGE_WARNING_EVENT, onStorageWarning)
    window.addEventListener(CLIENT_UPDATE_REQUIRED_EVENT, onUpdateRequired)
    return () => {
      window.removeEventListener(STORAGE_WARNING_EVENT, onStorageWarning)
      window.removeEventListener(CLIENT_UPDATE_REQUIRED_EVENT, onUpdateRequired)
    }
  }, [])

  const installUpdate = async () => {
    setIsUpdating(true)
    setUpdateFailed(false)
    try {
      await hardReloadApp()
    } catch {
      setIsUpdating(false)
      setUpdateFailed(true)
      setDismissed(false)
    }
  }

  if (isUpdating) {
    return (
      <AppLoadingScreen
        title="Memperbarui Jornal"
        message="Versi baru sedang dipasang. Data Anda tetap aman dan aplikasi akan terbuka kembali otomatis."
        overlay
      />
    )
  }

  if (dismissed || (!needRefresh && !storageWarning && !clientUpdateRequired && !updateFailed)) return null

  return (
    <aside
      className="pointer-events-none fixed inset-x-0 top-[calc(50px+env(safe-area-inset-top))] z-30 mx-auto flex w-full max-w-[600px] flex-col gap-2 overflow-hidden border-b border-white/20 bg-[#60a2d5] px-4 py-3 text-white shadow-[0_8px_24px_rgb(27_29_77/0.16)]"
      aria-live="polite"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white/15">
          {needRefresh || clientUpdateRequired ? <RefreshCw /> : <Download />}
        </span>
        <p className="min-w-0 flex-1 break-words text-sm leading-snug">
          {clientUpdateRequired
            ? "Versi Jornal ini perlu diperbarui agar data dapat dimuat kembali."
            : storageWarning
              ? "Penyimpanan perangkat bermasalah. Unduh backup agar data tetap aman."
              : updateFailed
                ? "Pembaruan belum berhasil. Periksa koneksi, lalu coba lagi."
                : "Versi baru Jornal siap dipakai."}
        </p>
        <Button
          size="icon"
          variant="ghost"
          className="pointer-events-auto -mr-2 -mt-1 size-10 shrink-0 text-white hover:bg-white/10"
          onClick={() => { setDismissed(true); setNeedRefresh(false) }}
          aria-label="Tutup pemberitahuan"
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <div className="pointer-events-auto flex justify-end gap-2">
        {(needRefresh || clientUpdateRequired || updateFailed) && (
          <Button size="sm" variant="secondary" onClick={() => void installUpdate()}>
            {updateFailed ? "Coba lagi" : needRefresh ? "Update" : "Muat ulang"}
          </Button>
        )}
        {storageWarning && <a href="/settings" className="rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold">Buka data</a>}
      </div>
    </aside>
  )
}
