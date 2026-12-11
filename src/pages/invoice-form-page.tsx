import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  AlertTriangle,
  Banknote,
  Copy,
  FilePen,
  FilePlus2,
  Hash,
  Package,
  Percent,
  Plus,
  Save,
  Send,
  Tag,
  Trash2,
  Truck,
  Undo2,
  UserPlus,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageLoading } from "@/components/loading-screen";
import { InvoiceProductField } from "@/components/invoice/invoice-product-field";
import { DateField } from "@/components/ui/date-field";
import { SelectField } from "@/components/ui/select-field";
import { TextField } from "@/components/ui/text-field";
import { MoneyField, ScaledNumberField } from "@/components/ui/scaled-number-field";
import { calculateInvoiceTotals } from "@/lib/invoice-math";
import {
  createInvoice,
  getInvoice,
  getInvoiceSettings,
  issueInvoice,
  listCustomers,
  listInvoiceProducts,
  OFFLINE_INVOICE_SYNCED_EVENT,
  queueInvoiceDraft,
  updateInvoice,
  setInvoicePaidAmount,
  type InvoiceDraftInput,
} from "@/lib/invoice-client";
import { formatRupiah, parseAmountInput, todayIsoDate } from "@/lib/format";
import { MAX_INVOICE_ITEMS, MAX_INVOICE_TOTAL, type Invoice, type InvoiceItemInput } from "@/lib/invoice-types";
import { activeCompany } from "@/lib/companies";
import { clearMirroredState, mirrorState, restoreState } from "@/lib/local-db";
import { getDataScope } from "@/lib/store";

function plusDays(dateText: string, days: number) {
  const date = new Date(`${dateText}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
function newItem(unitLabel = "pcs"): InvoiceItemInput {
  return {
    id: crypto.randomUUID(),
    description: "",
    quantityScaled: 1000,
    unitLabel,
    unitPrice: 0,
    sortOrder: 0,
  };
}
function initialDraft(
  storageKey: string,
  invoiceId: string | undefined,
  initialCustomerId: string | undefined,
  today: string,
) {
  const fallback: InvoiceDraftInput = {
    customerId: initialCustomerId || "",
    issueDate: today,
    dueDate: plusDays(today, 1),
    timezone: "Asia/Jakarta",
    items: [newItem()],
    discountAmount: 0,
    shippingAmount: 0,
    taxRateBps: 0,
    shippingMethod: "",
    auditIncluded: false,
  };
  if (invoiceId) return { form: fallback, restored: false };
  try {
    const saved = JSON.parse(
      sessionStorage.getItem(storageKey) || localStorage.getItem(storageKey) || "null",
    ) as InvoiceDraftInput | null;
    if (saved?.items?.length)
      return {
        form: { ...saved, customerId: initialCustomerId || saved.customerId },
        restored: true,
      };
  } catch {
    /* Ignore an invalid device-only draft. */
  }
  return { form: fallback, restored: false };
}
export function InvoiceFormPage({
  invoiceId,
  initialCustomerId,
}: {
  invoiceId?: string;
  initialCustomerId?: string;
}) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const today = todayIsoDate();
  const companyId = activeCompany()?.id || "none";
  const storageKey = `jornal.invoice-compose.${getDataScope()}.v2`;
  const [initial] = useState(() =>
    initialDraft(storageKey, invoiceId, initialCustomerId, today),
  );
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [customers, setCustomers] = useState<
    Array<{ id: string; name: string }>
  >([]);
  const [units, setUnits] = useState<string[]>(["pcs", "Lusin", "Kodi"]);
  const [defaultUnitLabel, setDefaultUnitLabel] = useState("pcs");
  const [dueDays, setDueDays] = useState(1);
  const [form, setForm] = useState<InvoiceDraftInput>(initial.form);
  const [draftReady, setDraftReady] = useState(Boolean(invoiceId || initial.restored));
  const restoredDraft = useRef(initial.restored);
  const userEditedDraft = useRef(false);
  const [productSearch, setProductSearch] = useState("");
  const [debouncedProductSearch, setDebouncedProductSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [correctedPaidAmount, setCorrectedPaidAmount] = useState("");
  const [paymentCorrectionReason, setPaymentCorrectionReason] = useState("");
  const updateForm = (updater: Parameters<typeof setForm>[0]) => {
    userEditedDraft.current = true;
    setForm(updater);
  };
  useEffect(() => {
    if (invoiceId || initial.restored) return;
    let cancelled = false;
    void restoreState(storageKey)
      .then((value) => {
        const saved = value as InvoiceDraftInput | undefined;
        if (cancelled || userEditedDraft.current || !saved?.items?.length) return;
        restoredDraft.current = true;
        setForm({ ...saved, customerId: initialCustomerId || saved.customerId });
      })
      .catch(() => undefined)
      .finally(() => { if (!cancelled) setDraftReady(true); });
    return () => { cancelled = true; };
  }, [initial.restored, initialCustomerId, invoiceId, storageKey]);
  useEffect(() => {
    void Promise.all([
      listCustomers({ perPage: 100 }),
      getInvoiceSettings(),
      invoiceId ? getInvoice(invoiceId) : Promise.resolve(null),
    ])
      .then(([customerPage, config, detail]) => {
        setCustomers(customerPage.items);
        setUnits(
          config.units
            .filter((unit) => unit.status === "ACTIVE")
            .map((unit) => unit.label),
        );
        const configuredDefaultUnit = config.units.find(
          (unit) => unit.id === config.settings.defaultUnitId && unit.status === "ACTIVE",
        )?.label || "pcs";
        setDefaultUnitLabel(configuredDefaultUnit);
        setDueDays(config.settings.defaultDueDays);
        if (!invoiceId && !restoredDraft.current)
          setForm((current) => ({
            ...current,
            items: [
              newItem(configuredDefaultUnit),
            ],
            dueDate: plusDays(
              current.issueDate,
              config.settings.defaultDueDays,
            ),
          }));
        if (detail) {
          setInvoice(detail.invoice);
          setForm({
            auditIncluded: detail.invoice.auditIncluded === true,
            customerId: detail.invoice.customerId,
            issueDate: detail.invoice.issueDate,
            dueDate: detail.invoice.dueDate,
            timezone: detail.invoice.timezone,
            items: detail.invoice.items,
            shippingMethod: detail.invoice.shippingMethod || "",
            discountAmount: detail.invoice.discountAmount,
            shippingAmount: detail.invoice.shippingAmount,
            taxRateBps: detail.invoice.taxRateBps,
          });
        }
      })
      .catch((cause) => setError(String(cause)));
  }, [initial.restored, invoiceId]);
  useEffect(() => {
    if (invoiceId || !draftReady) return;
    const timer = window.setTimeout(() => {
      const serialized = JSON.stringify(form);
      try {
        sessionStorage.setItem(storageKey, serialized);
        localStorage.setItem(storageKey, serialized);
      } catch { /* IndexedDB remains available */ }
      void mirrorState(storageKey, form).catch(() => undefined);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [draftReady, form, invoiceId, storageKey]);
  useEffect(() => {
    if (invoiceId) return;
    const onSynced = (event: Event) => {
      const detail = (event as CustomEvent<{ kind?: string; storageKey?: string; serverId?: string }>).detail;
      if (detail?.kind !== "invoice" || detail.storageKey !== storageKey || !detail.serverId) return;
      void navigate({ to: "/invoices/$invoiceId", params: { invoiceId: detail.serverId } });
    };
    window.addEventListener(OFFLINE_INVOICE_SYNCED_EVENT, onSynced);
    return () => window.removeEventListener(OFFLINE_INVOICE_SYNCED_EVENT, onSynced);
  }, [invoiceId, navigate, storageKey]);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedProductSearch(productSearch.trim()), 180);
    return () => window.clearTimeout(timer);
  }, [productSearch]);
  const productSuggestions = useQuery({
    queryKey: ["invoice", "products", companyId, debouncedProductSearch.toLocaleLowerCase("id-ID")],
    queryFn: () => listInvoiceProducts(debouncedProductSearch),
    enabled: debouncedProductSearch.length > 0,
    staleTime: 60_000,
  });
  const totals = useMemo(() => {
    try {
      return calculateInvoiceTotals(
        form.items,
        form.discountAmount === undefined ? 0 : form.discountAmount,
        form.shippingAmount === undefined ? 0 : form.shippingAmount,
        form.taxRateBps === undefined ? 0 : form.taxRateBps,
      ).totals;
    } catch {
      return null;
    }
  }, [form]);
  const setItem = (index: number, patch: Partial<InvoiceItemInput>) =>
    updateForm((current) => ({
      ...current,
      items: current.items.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...patch } : item,
      ),
    }));
  const duplicateItem = (index: number) =>
    updateForm((current) => {
      if (current.items.length >= MAX_INVOICE_ITEMS) return current;
      const items = [...current.items];
      items.splice(index + 1, 0, { ...items[index], id: crypto.randomUUID() });
      return { ...current, items: items.map((item, sortOrder) => ({ ...item, sortOrder })) };
    });
  const persist = async (publish: boolean) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (!invoice && navigator.onLine === false) {
        await queueInvoiceDraft(form, publish, storageKey);
        setNotice(publish
          ? "Invoice disimpan di perangkat dan akan diterbitkan otomatis saat kembali online."
          : "Draft disimpan di perangkat dan akan disinkronkan otomatis saat kembali online.");
        return;
      }
      const saved = invoice
        ? await updateInvoice(invoice, form)
        : await createInvoice(form);
      const result = publish && saved.invoice.status === "DRAFT"
        ? await issueInvoice(saved.invoice)
        : saved;
      sessionStorage.removeItem(storageKey);
      localStorage.removeItem(storageKey);
      await clearMirroredState(storageKey).catch(() => undefined);
      await client.invalidateQueries({ queryKey: ["invoice"] });
      await navigate({
        to: "/invoices/$invoiceId",
        params: { invoiceId: result.invoice.id },
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Invoice gagal disimpan";
      const connectivityFailure = cause instanceof TypeError || /failed to fetch|network|offline|load failed/i.test(message);
      if (!invoice && connectivityFailure) {
        await queueInvoiceDraft(form, publish, storageKey);
        setNotice(publish
          ? "Koneksi terputus. Invoice diamankan di perangkat dan akan diterbitkan saat online."
          : "Koneksi terputus. Draft diamankan di perangkat dan akan disinkronkan saat online.");
        return;
      }
      setError(
        message,
      );
    } finally {
      setBusy(false);
    }
  };
  const revising = invoice?.status === "UNPAID" && !(invoice.paidAmount ?? 0);
  const editable = !invoice || invoice.status === "DRAFT" || revising;
  if (invoiceId && !invoice) {
    if (!error) return <PageLoading label="Memuat invoice…" />;
    return <p className="rounded-[10px] bg-red-50 p-3 text-sm text-red-700">{error}</p>;
  }
  if (invoice && (invoice.paidAmount ?? 0) > 0) {
    const currentPaid = invoice.paidAmount ?? 0;
    const nextPaid = parseAmountInput(correctedPaidAmount);
    return <div className="space-y-4 pb-8">
      <header><h1 className="flex items-center gap-2 text-2xl"><FilePen className="size-5 text-primary" aria-hidden="true" />Koreksi total terbayar</h1><p className="text-sm text-muted-foreground">Sesuaikan jumlah yang sudah dibayar, termasuk bila pembayaran melebihi total invoice.</p></header>
      {error && <p role="alert" className="rounded-[10px] bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <Card><CardContent className="grid gap-3 p-4">
        <p className="text-sm">Total invoice: <strong>{formatRupiah(invoice.grandTotal)}</strong></p>
        <p className="text-sm">Sudah dibayar: <strong>{formatRupiah(currentPaid)}</strong></p>
        <TextField label="Total sudah dibayar setelah koreksi" type="amount" prefix="Rp" value={correctedPaidAmount} onChange={setCorrectedPaidAmount} placeholder="0 untuk belum bayar" />
        <TextField label="Alasan perubahan pembayaran" value={paymentCorrectionReason} onChange={setPaymentCorrectionReason} placeholder="Contoh: nominal transfer keliru" />
        {Number.isSafeInteger(nextPaid) && nextPaid > invoice.grandTotal && nextPaid <= MAX_INVOICE_TOTAL && <p className="text-sm font-medium text-amber-800">Lebih bayar {formatRupiah(nextPaid - invoice.grandTotal)}. Total invoice tetap {formatRupiah(invoice.grandTotal)}.</p>}
        <p className="text-xs text-muted-foreground">Transaksi pemasukan yang dikoreksi akan ikut berubah. Isi 0 untuk kembali ke belum bayar; isi invoice dapat direvisi setelahnya.</p>
        <Button disabled={busy || !correctedPaidAmount.trim() || !paymentCorrectionReason.trim() || !Number.isSafeInteger(nextPaid) || nextPaid < 0 || nextPaid > MAX_INVOICE_TOTAL || nextPaid === currentPaid} onClick={() => void (async () => {
          setBusy(true); setError("");
          try {
            const result = await setInvoicePaidAmount(invoice, nextPaid, paymentCorrectionReason.trim());
            await client.invalidateQueries({ queryKey: ["invoice"] });
            try { sessionStorage.setItem("jornal.invoice-correction-saved", result.invoice.id); } catch { /* navigation still succeeds without a notice */ }
            await navigate({ to: "/invoices/$invoiceId", params: { invoiceId: result.invoice.id }, replace: true });
          } catch (cause) { setError(cause instanceof Error ? cause.message : "Pembayaran gagal dikoreksi."); }
          finally { setBusy(false); }
        })()}><Undo2 aria-hidden="true" />Simpan koreksi pembayaran</Button>
      </CardContent></Card>
      <Link to="/invoices/$invoiceId" params={{ invoiceId: invoice.id }} className="inline-block text-sm font-semibold text-[var(--link)] underline">Kembali ke invoice</Link>
    </div>;
  }
  return (
    <div className="min-w-0 space-y-4 pb-28 sm:pb-8">
      <header>
        <h1 className="flex items-center gap-2 text-2xl">
          {invoice ? (
            <FilePen className="size-5 text-primary" aria-hidden="true" />
          ) : (
            <FilePlus2 className="size-5 text-primary" aria-hidden="true" />
          )}
          {revising ? "Revisi Invoice" : invoice ? "Edit draft" : "Buat Invoice"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {revising
            ? "Invoice belum lunas dapat direvisi. Nomor sequence tetap dipertahankan."
            : "Nomor resmi dibuat saat invoice diterbitkan. Draft di perangkat dipulihkan otomatis setelah kembali atau refresh."}
        </p>
      </header>
      {error && (
        <p className="flex items-start gap-2 rounded-[10px] bg-red-50 p-3 text-sm text-red-700">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}
      {notice && <p className="rounded-[10px] bg-blue-50 p-3 text-sm text-blue-800" role="status">{notice}</p>}
      <Card>
        <CardContent className="grid gap-4 p-4">
          <SelectField
            label="Pelanggan"
            icon={Users}
            value={form.customerId}
            onChange={(customerId) =>
              updateForm((current) => ({ ...current, customerId }))
            }
            placeholder="Pilih pelanggan"
            searchable
            searchPlaceholder="Cari pelanggan…"
            options={customers.map((customer) => ({
              value: customer.id,
              label: customer.name,
            }))}
          />
          {!invoiceId && (
            <Link
              to="/customers/new"
              search={{ returnTo: "/invoices/new" }}
              className="inline-flex min-w-0 items-start gap-1.5 text-sm font-semibold leading-5 text-[var(--link)]"
            >
              <UserPlus className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              Tambah pelanggan tanpa kehilangan draft
            </Link>
          )}
          <div className="grid min-w-0 gap-3 min-[420px]:grid-cols-2">
            <DateField
              label="Tanggal invoice"
              value={form.issueDate}
              onChange={(issueDate) =>
                updateForm((current) => ({
                  ...current,
                  issueDate,
                  dueDate: plusDays(issueDate, dueDays),
                }))
              }
            />
            <DateField
              label="Jatuh tempo"
              value={form.dueDate}
              onChange={(dueDate) =>
                updateForm((current) => ({ ...current, dueDate }))
              }
            />
          </div>
        </CardContent>
      </Card>
      {form.items.map((item, index) => (
        <Card key={item.id}>
          <CardContent className="grid gap-3 p-4">
            <div className="flex items-center justify-between">
              <strong className="flex items-center gap-2">
                <Package className="size-4 text-primary" aria-hidden="true" />
                Item {index + 1}
              </strong>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-11"
                  aria-label={`Duplikat item ${index + 1}`}
                  title={`Duplikat item ${index + 1}`}
                  disabled={form.items.length >= MAX_INVOICE_ITEMS}
                  onClick={() => duplicateItem(index)}
                >
                  <Copy className="size-5" aria-hidden="true" />
                </Button>
                {form.items.length > 1 && (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-11 text-red-700 hover:bg-red-50 hover:text-red-700"
                    aria-label={`Hapus item ${index + 1}`}
                    title={`Hapus item ${index + 1}`}
                    onClick={() =>
                      updateForm((current) => ({
                        ...current,
                        items: current.items
                          .filter((_, i) => i !== index)
                          .map((item, sortOrder) => ({ ...item, sortOrder })),
                      }))
                    }
                  >
                    <Trash2 className="size-5" aria-hidden="true" />
                  </Button>
                )}
              </div>
            </div>
            <InvoiceProductField
              value={item.description}
              onChange={(description) => setItem(index, { description })}
              onSearch={setProductSearch}
              suggestions={productSuggestions.data?.items ?? []}
              loading={productSuggestions.isFetching}
              onSelect={(product) => setItem(index, {
                productKey: product.productKey,
                description: product.description,
                unitId: product.unitId,
                unitLabel: product.unitLabel,
                unitPrice: product.unitPrice,
              })}
            />
            <div className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3">
              <ScaledNumberField
                label="Jumlah"
                icon={Hash}
                className="min-w-0"
                digits={3}
                value={item.quantityScaled}
                onChange={(value) =>
                  setItem(index, {
                    quantityScaled: value,
                  })
                }
              />
              <SelectField
                label="Satuan"
                className="min-w-0"
                value={item.unitLabel}
                onChange={(unitLabel) => setItem(index, { unitLabel })}
                searchable
                searchPlaceholder="Cari satuan…"
                options={units.map((unit) => ({ value: unit, label: unit }))}
              />
              <MoneyField
                label="Harga/unit"
                icon={Banknote}
                className="col-span-2 min-w-0 sm:col-span-1"
                value={item.unitPrice === undefined ? 0 : item.unitPrice}
                onChange={(value) =>
                  setItem(index, { unitPrice: value })
                }
              />
            </div>
          </CardContent>
        </Card>
      ))}
      <Button
        variant="outline"
        className="w-full"
        disabled={form.items.length >= MAX_INVOICE_ITEMS}
        onClick={() =>
          updateForm((current) => ({
            ...current,
            items: [
              ...current.items.map((item, sortOrder) => ({ ...item, sortOrder })),
              { ...newItem(defaultUnitLabel), sortOrder: current.items.length },
            ],
          }))
        }
      >
        <Plus aria-hidden="true" />
        Tambah item
      </Button>
      <Card>
        <CardContent className="grid gap-3 p-4">
          <div className="grid min-w-0 gap-3 min-[420px]:grid-cols-2">
            <MoneyField
              label="Diskon"
              icon={Tag}
              value={form.discountAmount === undefined ? 0 : form.discountAmount}
              onChange={(value) =>
                updateForm((current) => ({
                  ...current,
                  discountAmount: value,
                }))
              }
            />
            <MoneyField
              label="Ongkir"
              icon={Truck}
              value={form.shippingAmount === undefined ? 0 : form.shippingAmount}
              onChange={(value) =>
                updateForm((current) => ({
                  ...current,
                  shippingAmount: value,
                }))
              }
            />
            <ScaledNumberField
              label="Pajak (%)"
              icon={Percent}
              digits={2}
              value={form.taxRateBps === undefined ? 0 : form.taxRateBps}
              onChange={(value) =>
                updateForm((current) => ({
                  ...current,
                  taxRateBps: value,
                }))
              }
            />
            <TextField
              label="Pengiriman"
              icon={Truck}
              value={form.shippingMethod || ""}
              onChange={(shippingMethod) =>
                updateForm((current) => ({ ...current, shippingMethod }))
              }
            />
          </div>
          <div className="flex min-w-0 items-start justify-between gap-3 border-t pt-3 text-lg font-semibold">
            <span>Total</span>
            <span className="min-w-0 break-words text-right tabular-nums">
              {formatRupiah(totals?.grandTotal || 0)}
            </span>
          </div>
        </CardContent>
      </Card>
      <label className="flex items-start gap-3 rounded-[10px] border bg-secondary/40 p-3 text-sm">
        <input type="checkbox" checked={form.auditIncluded === true} disabled={!editable || busy} onChange={(event) => updateForm((current) => ({ ...current, auditIncluded: event.target.checked }))} className="mt-1 size-4" />
        <span><strong className="block">Masukkan ke pembukuan audit</strong><span className="text-xs text-muted-foreground">Pembayaran invoice ini ikut dihitung saat pembukuan audit aktif. Jika tidak dicentang, pembayaran hanya masuk pembukuan aktual.</span></span>
      </label>
      {editable ? revising ? (
        <Button
          className="w-full"
          disabled={busy || !totals || !form.customerId}
          onClick={() => void persist(false)}
        >
          <Save aria-hidden="true" />
          {busy ? "Menyimpan revisi…" : "Simpan Revisi"}
        </Button>
      ) : (
        <div className="grid gap-3 min-[420px]:grid-cols-2">
          <Button
            variant="outline"
            disabled={busy || !totals || !form.customerId}
            onClick={() => void persist(false)}
          >
            <Save aria-hidden="true" />
            Simpan Draft
          </Button>
          <Button
            disabled={busy || !totals || !form.customerId}
            onClick={() => void persist(true)}
          >
            <Send aria-hidden="true" />
            Terbitkan
          </Button>
        </div>
      ) : (
        <p className="rounded-[10px] bg-amber-50 p-3 text-sm text-amber-800">
          Invoice yang sudah lunas atau dibatalkan tidak dapat direvisi.
        </p>
      )}
    </div>
  );
}
