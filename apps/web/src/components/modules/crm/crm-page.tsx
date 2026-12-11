"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";
import {
  Users,
  Search,
  Plus,
  Phone,
  MessageCircle,
  Trash2,
  Download,
  ChevronDown,
  Home,
  FileSpreadsheet,
  History,
  Clock,
  HelpCircle,
  Flame,
} from "lucide-react";
import { useMenuGuide } from "@/lib/use-menu-guide";
import { MenuGuideBanner } from "@/components/dashboard/menu-guide-banner";
import { useAppStore } from "@/lib/app-store";
import { useAuthStore } from "@/lib/auth-store";
import { MOCK_CRM_CONTACTS } from "@/lib/mock-data";

export interface ContactData {
  id: string;
  name: string;
  phone: string;
  email?: string | null;
  company?: string | null;
  address?: string | null;
  notes?: string | null;
  status: string;
  source?: string;
  metadata?: {
    perumahan?: string;
    tipeUnit?: string;
    hargaUnit?: number | string;
    [key: string]: any;
  } | null;
  createdAt: string;
  updatedAt: string;
  conversations?: any[];
}

export interface PropertyGroup {
  id: string;
  name: string;
  category?: string;
  items: { id: string; code: string; houseType?: string; price?: number; status: string }[];
}

const CONTACTS_PAGE_SIZE = 50;

function parseContactsPage(body: any, fallbackPage: number, fallbackLimit: number) {
  const candidates = [body?.data?.data, body?.data, body].filter(Boolean);
  const paginated = candidates.find((candidate) => Array.isArray(candidate.items));
  if (paginated) {
    return {
      items: paginated.items as ContactData[],
      total: Number.isFinite(Number(paginated.total)) ? Number(paginated.total) : paginated.items.length,
      page: Number(paginated.page) || fallbackPage,
      limit: Number(paginated.limit) || fallbackLimit,
    };
  }
  const items = candidates.find(Array.isArray);
  if (items) return { items: items as ContactData[], total: items.length, page: fallbackPage, limit: fallbackLimit };
  throw new Error("Format daftar pelanggan tidak valid");
}

const DEFAULT_PERUMAHAN_CATALOG = [
  { name: "Griya Amanah 2", types: [{ name: "Tipe 40", price: 295000000 }, { name: "Tipe 36", price: 192800000 }] },
  { name: "Zafi Residence", types: [{ name: "Tipe 36", price: 192800000 }, { name: "Tipe 45", price: 260000000 }] },
  { name: "Kahyana Residence", types: [{ name: "Tipe 36", price: 192800000 }, { name: "Tipe 40", price: 245000000 }] },
];

const PROSPECT_STATUS_OPTIONS = [
  { value: "Follow-Up", label: "Follow-Up" },
  { value: "Survey", label: "Survey Lokasi" },
  { value: "SLIK", label: "Cek SLIK / Bank" },
  { value: "Booking", label: "Booking Unit" },
  { value: "Closing", label: "Closing / Akad" },
  { value: "Batal", label: "Batal / Pending" },
];

function formatRupiah(val: number | string | undefined | null): string {
  if (val === undefined || val === null || val === "") return "";
  const num = typeof val === "number" ? val : Number(String(val).replace(/\D/g, ""));
  if (isNaN(num) || num === 0) return "";
  return num.toLocaleString("id-ID");
}

function parseRupiahNumber(val: string): number {
  const digits = val.replace(/\D/g, "");
  return digits ? Number(digits) : 0;
}

function getLatestNote(notes?: string | null): string {
  if (!notes) return "";
  const lines = notes.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 ? lines[lines.length - 1] : "";
}

interface StatusLogItem {
  status: string;
  notes: string;
  timestamp: string;
}

function getContactStatusLogs(c: ContactData): StatusLogItem[] {
  if (Array.isArray(c.metadata?.statusLogs) && c.metadata.statusLogs.length > 0) {
    return (c.metadata.statusLogs as any[])
      .map((l: any) => ({
        status: l.status || c.status || "Follow-Up",
        notes: l.notes || "",
        timestamp: l.timestamp || c.updatedAt || c.createdAt,
      }))
      .reverse();
  }

  // Fallback untuk data lama yang riwayatnya tersimpan berbaris-baris (\n) di catatan
  if (c.notes && c.notes.includes("\n")) {
    const lines = c.notes.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return lines
      .map((line, idx) => ({
        status: idx === lines.length - 1 ? (c.status || "Follow-Up") : "Follow-Up",
        notes: line,
        timestamp: idx === lines.length - 1 ? c.updatedAt : c.createdAt,
      }))
      .reverse();
  }

  return [
    {
      status: c.status || "Follow-Up",
      notes: c.notes || "Belum ada catatan",
      timestamp: c.updatedAt || c.createdAt,
    },
  ];
}

function formatLogTimestamp(ts: string): string {
  try {
    const d = new Date(ts);
    if (isNaN(d.getTime())) return ts;
    return d.toLocaleString("id-ID", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return ts;
  }
}

export function CrmPage() {
  const { setView, setActiveContactId } = useAppStore();
  const { user } = useAuthStore();
  const userRole = user?.role;
  const userTenantId = user?.tenantId;
  const userId = user?.id;
  const userEmail = user?.email;
  const [allContacts, setAllContacts] = useState<ContactData[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [usingDemoSamples, setUsingDemoSamples] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [propertyGroups, setPropertyGroups] = useState<PropertyGroup[]>([]);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [selectedLogContact, setSelectedLogContact] = useState<ContactData | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const filterRefreshRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const filterRefreshControllerRef = useRef<AbortController | null>(null);

  const { seen, markSeen, reset } = useMenuGuide("crm");

  // Hanya akun demo (tanpa tenant nyata) yang boleh melihat katalog contoh —
  // tenant asli tanpa katalog sendiri harus melihat daftar kosong, bukan data tenant demo lain.
  const isDemoAccount =
    userId?.startsWith("u-") ||
    userEmail?.includes("demo") ||
    (process.env.NODE_ENV !== "production" && !userTenantId);

  // Debounce search — hanya filter setelah user berhenti mengetik 400ms
  const handleSearchChange = (val: string) => {
    setSearchInput(val);
    setPage(1);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => setDebouncedSearch(val), 400);
  };

  useEffect(() => () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (filterRefreshRef.current) clearTimeout(filterRefreshRef.current);
    filterRefreshControllerRef.current?.abort();
  }, []);

  // Fetch katalog perumahan (sekali saat mount)
  const fetchPropertyGroups = useCallback(async () => {
    try {
      const tenantId = userTenantId || "";
      const res = await fetch(`/api/v1/availability/groups?tenantId=${tenantId}`);
      if (!res.ok) return [] as PropertyGroup[];
      const json = await res.json();
      return (Array.isArray(json) ? json : (json?.data ?? [])) as PropertyGroup[];
    } catch { return [] as PropertyGroup[]; }
  }, [userTenantId]);

  // Fetch once, then filter and paginate locally. The contacts endpoint still
  // scans the full tenant list, so querying it on every search/page change
  // would repeat that database work without reducing it.
  const requestContacts = useCallback(async (signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (userRole === "superadmin" && userTenantId) params.set("tenantId", userTenantId);
    const query = params.size ? `?${params.toString()}` : "";
    const res = await fetch(`/api/v1/contacts${query}`, { signal });
    if (!res.ok) throw new Error("Gagal memuat daftar pelanggan");
    const result = parseContactsPage(await res.json(), 1, CONTACTS_PAGE_SIZE);
    const usingDemoSamples = result.total === 0 && isDemoAccount;
    return {
      items: usingDemoSamples ? MOCK_CRM_CONTACTS as ContactData[] : result.items,
      usingDemoSamples,
    };
  }, [userRole, userTenantId, isDemoAccount]);

  const fetchContacts = useCallback(async (signal?: AbortSignal, showLoading = true) => {
    if (showLoading) setLoading(true);
    try {
      const result = await requestContacts(signal);
      setLoadError(false);
      setUsingDemoSamples(result.usingDemoSamples);
      setAllContacts(result.items);
    } catch {
      if (signal?.aborted) return;
      setUsingDemoSamples(false);
      setLoadError(true);
    } finally {
      if (!signal?.aborted && showLoading) setLoading(false);
    }
  }, [requestContacts]);

  useEffect(() => {
    let mounted = true;
    void fetchPropertyGroups().then((groups) => {
      if (mounted) setPropertyGroups(groups);
    });
    return () => { mounted = false; };
  }, [fetchPropertyGroups]);

  useEffect(() => {
    const controller = new AbortController();
    void requestContacts(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setLoadError(false);
        setUsingDemoSamples(result.usingDemoSamples);
        setAllContacts(result.items);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setUsingDemoSamples(false);
        setLoadError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [requestContacts]);

  // Katalog perumahan dari database atau fallback
  const perumahanCatalog = useMemo(() => {
    if (propertyGroups.length > 0) {
      return propertyGroups.map((g) => {
        const typesMap = new Map<string, number>();
        g.items?.forEach((item) => {
          if (item.houseType && !typesMap.has(item.houseType)) {
            typesMap.set(item.houseType, item.price ? Number(item.price) : 0);
          }
        });
        const types = Array.from(typesMap.entries()).map(([name, price]) => ({ name, price }));
        return { name: g.name, types: types.length > 0 ? types : [{ name: "Tipe Standar", price: 0 }] };
      });
    }
    // Tenant asli tanpa katalog sendiri: jangan tampilkan nama properti tenant demo lain.
    return isDemoAccount ? DEFAULT_PERUMAHAN_CATALOG : [];
  }, [propertyGroups, isDemoAccount]);

  const filteredContacts = useMemo(() => {
    const query = debouncedSearch.trim().toLocaleLowerCase();
    return allContacts.filter((contact) => {
      const matchesSearch = !query || [
        contact.name,
        contact.phone,
        contact.email,
        contact.company,
        contact.metadata?.perumahan,
        contact.notes,
      ].some((value) => String(value || "").toLocaleLowerCase().includes(query));
      const matchesStatus = statusFilter === "ALL"
        || (statusFilter === "HOT" && contact.metadata?.leadScore === "HOT")
        || (statusFilter === "Follow-Up" && ["Follow-Up", "INQUIRY", "NEW"].includes(contact.status))
        || (statusFilter !== "HOT" && statusFilter !== "Follow-Up" && contact.status === statusFilter);
      return matchesSearch && matchesStatus;
    });
  }, [allContacts, debouncedSearch, statusFilter]);
  const pageCount = Math.max(1, Math.ceil(filteredContacts.length / CONTACTS_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visibleContacts = useMemo(
    () => filteredContacts.slice((currentPage - 1) * CONTACTS_PAGE_SIZE, currentPage * CONTACTS_PAGE_SIZE),
    [filteredContacts, currentPage],
  );

  const persistContactPatch = async (contactId: string, payload: any, refreshResults = false) => {
    if (usingDemoSamples) return;
    try {
      const response = await fetch(`/api/v1/contacts/${contactId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error("Gagal menyimpan perubahan pelanggan");
      setSaveError(false);
      if (refreshResults) {
        if (filterRefreshRef.current) clearTimeout(filterRefreshRef.current);
        filterRefreshControllerRef.current?.abort();
        filterRefreshRef.current = setTimeout(() => {
          const controller = new AbortController();
          filterRefreshControllerRef.current = controller;
          void fetchContacts(controller.signal, false);
        }, 500);
      }
    } catch {
      setSaveError(true);
      void fetchContacts(undefined, false);
    }
  };

  // Update optimistically, then report a failed save instead of hiding it.
  const handleFieldChange = async (contactId: string, fieldPath: string, value: any) => {
    setAllContacts((prev) =>
      prev.map((c) => {
        if (c.id !== contactId) return c;
        if (fieldPath.startsWith("metadata.")) {
          const key = fieldPath.split(".")[1];
          return { ...c, metadata: { ...(c.metadata ?? {}), [key]: value } };
        }
        return { ...c, [fieldPath]: value };
      })
    );
    const target = allContacts.find((c) => c.id === contactId);
    let payload: any;
    if (fieldPath.startsWith("metadata.")) {
      const key = fieldPath.split(".")[1];
      payload = { metadata: { ...(target?.metadata ?? {}), [key]: value } };
    } else {
      payload = { [fieldPath]: value };
    }
    const fieldAffectsFilter =
      (fieldPath === "status" && statusFilter !== "ALL") ||
      (statusFilter === "HOT" && fieldPath === "metadata.leadScore") ||
      (Boolean(debouncedSearch) && ["name", "phone", "notes", "metadata.perumahan"].includes(fieldPath));
    await persistContactPatch(contactId, payload, fieldAffectsFilter);
  };

  const handlePerumahanSelect = async (contactId: string, perumahanName: string) => {
    const cluster = perumahanCatalog.find((p) => p.name === perumahanName);
    const defaultType = cluster?.types?.[0]?.name ?? "";
    const defaultPrice = cluster?.types?.[0]?.price ?? 0;
    const target = allContacts.find((c) => c.id === contactId);
    const newMeta = {
      ...(target?.metadata ?? {}),
      perumahan: perumahanName,
      tipeUnit: defaultType,
      hargaUnit: defaultPrice > 0 ? defaultPrice : (target?.metadata?.hargaUnit ?? ""),
    };
    setAllContacts((prev) =>
      prev.map((c) => (c.id === contactId ? { ...c, metadata: newMeta } : c))
    );
    await persistContactPatch(contactId, { metadata: newMeta }, Boolean(debouncedSearch));
  };

  const handleTipeUnitSelect = async (contactId: string, perumahanName: string, tipeName: string) => {
    const cluster = perumahanCatalog.find((p) => p.name === perumahanName);
    const suggestedPrice = cluster?.types?.find((t) => t.name === tipeName)?.price ?? 0;
    const target = allContacts.find((c) => c.id === contactId);
    const newMeta = {
      ...(target?.metadata ?? {}),
      tipeUnit: tipeName,
      ...(suggestedPrice > 0 ? { hargaUnit: suggestedPrice } : {}),
    };
    setAllContacts((prev) =>
      prev.map((c) => (c.id === contactId ? { ...c, metadata: newMeta } : c))
    );
    await persistContactPatch(contactId, { metadata: newMeta });
  };

  const handleAddRow = async () => {
    const newContact: ContactData = {
      id: "",
      name: "Anonim",
      phone: `08${Math.floor(100000000 + Math.random() * 900000000)}`,
      email: null,
      status: "Follow-Up",
      notes: "",
      metadata: {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (usingDemoSamples) {
      const demoContact = { ...newContact, id: `demo-crm-${Date.now()}` };
      const demoContacts = MOCK_CRM_CONTACTS as ContactData[];
      setAllContacts([demoContact, ...demoContacts]);
      setUsingDemoSamples(true);
      setSearchInput("");
      setDebouncedSearch("");
      setStatusFilter("ALL");
      setPage(1);
      return;
    }
    try {
      const res = await fetch("/api/v1/contacts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newContact.name, phone: newContact.phone, status: newContact.status, metadata: newContact.metadata, source: "CRM" }),
      });
      if (!res.ok) throw new Error("Gagal menambah pelanggan");
      const body = await res.json().catch(() => null);
      const saved = body?.data?.data ?? body?.data ?? body;
      if (!saved?.id) throw new Error("Server tidak mengembalikan ID pelanggan");
      const savedContact = { ...newContact, ...(saved && typeof saved === "object" ? saved : {}), id: saved?.id || newContact.id };
      setAllContacts((prev) => [savedContact, ...prev.filter((contact) => contact.id !== savedContact.id)]);
      setSaveError(false);
      setSearchInput("");
      setDebouncedSearch("");
      setStatusFilter("ALL");
      setPage(1);
    } catch {
      setSaveError(true);
    }
  };

  const handleDeleteRow = (id: string) => {
    setDeleteConfirmId(id);
  };

  const executeDeleteRow = async () => {
    if (!deleteConfirmId) return;
    const id = deleteConfirmId;
    setDeleteConfirmId(null);
    if (usingDemoSamples) {
      setAllContacts((prev) => prev.filter((contact) => contact.id !== id));
      return;
    }
    try {
      const res = await fetch(`/api/v1/contacts/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Gagal menghapus pelanggan");
      const remainingOnPage = visibleContacts.length - 1;
      setAllContacts((prev) => prev.filter((contact) => contact.id !== id));
      setSaveError(false);
      if (remainingOnPage === 0 && page > 1) setPage((current) => current - 1);
    } catch {
      setSaveError(true);
    }
  };

  const handleExportCsv = async () => {
    setExporting(true);
    setExportError(false);
    try {
      const exportContacts: ContactData[] = [];
      exportContacts.push(...filteredContacts);
    const headers = ["No.", "Nama Pelanggan", "No. WhatsApp", "Produk Diminati", "Varian", "Harga (Rp)", "Status", "Catatan"];
    const rows = exportContacts.map((c, idx) => {
      const cleanPhone = (c.phone || "").replace(/@(c\.us|s\.whatsapp\.net|lid|broadcast)$/i, "").replace(/^\+/, "");
      const selectedPerumahan = c.metadata?.perumahan || "-";
      const cluster = perumahanCatalog.find((p) => p.name === selectedPerumahan);
      const selectedTipe = c.metadata?.tipeUnit || "-";
      const displayPrice = c.metadata?.hargaUnit ? formatRupiah(c.metadata.hargaUnit) : "-";

      return [
        idx + 1,
        `"${(c.name ?? "").replace(/"/g, '""')}"`,
        `"${cleanPhone}"`,
        `"${selectedPerumahan.replace(/"/g, '""')}"`,
        `"${selectedTipe.replace(/"/g, '""')}"`,
        `"${displayPrice}"`,
        `"${c.status ?? ""}"`,
        `"${(c.notes ?? "").replace(/\r?\n/g, " ").replace(/"/g, '""')}"`,
      ].join(",");
    });
    const csv = "\uFEFF" + [headers.join(","), ...rows].join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `Data_Pelanggan_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    } catch {
      setExportError(true);
    } finally {
      setExporting(false);
    }
  };

  // ─── Komponen inline untuk dropdown sel tabel ─────────────────────────────
  function CellSelect({
    value,
    options,
    onValueChange,
    placeholder,
  }: {
    value: string;
    options: { value: string; label: string }[];
    onValueChange: (v: string) => void;
    placeholder?: string;
  }) {
    const allOptions = options.some((o) => o.value === value)
      ? options
      : [...options, { value, label: value }];

    return (
      <Select value={value} onValueChange={onValueChange}>
        <SelectTrigger
          size="sm"
          className="h-7 w-full min-w-0 text-xs border-transparent bg-transparent hover:bg-muted/60 hover:border-border focus:border-emerald-500 focus-visible:ring-emerald-500/30 focus-visible:border-emerald-500 shadow-none px-2 gap-1 [&>span]:truncate [&>span]:block"
        >
          <SelectValue placeholder={placeholder ?? "Pilih..."} />
        </SelectTrigger>
        <SelectContent className="text-xs">
          {allOptions.map((o) => (
            <SelectItem key={o.value} value={o.value} className="text-xs">
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  // ─── Komponen inline untuk dropdown mobile ────────────────────────────────
  function MobileCellSelect({
    label,
    value,
    options,
    onValueChange,
  }: {
    label: string;
    value: string;
    options: { value: string; label: string }[];
    onValueChange: (v: string) => void;
  }) {
    const allOptions = options.some((o) => o.value === value)
      ? options
      : [...options, { value, label: value }];
    return (
      <div className="flex items-center gap-2">
        <span className="text-[11px] text-muted-foreground w-24 shrink-0">{label}:</span>
        <Select value={value} onValueChange={onValueChange}>
          <SelectTrigger size="sm" aria-label={label} className="flex-1 min-h-11 text-base sm:min-h-8 sm:text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="text-xs">
            {allOptions.map((o) => (
              <SelectItem key={o.value} value={o.value} className="text-xs">{o.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    );
  }

  return (
    <div className="flex flex-col flex-1 min-h-full lg:min-h-0 gap-3 p-4 lg:p-2 pb-20 lg:pb-2 overflow-y-auto lg:overflow-hidden">
      {/* HEADER */}
      <div data-motion="toolbar" className="rounded-xl border bg-card p-4 sm:p-5 shadow-xs shrink-0">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-emerald-100 dark:bg-emerald-950/40 text-emerald-600 grid place-items-center shrink-0">
              <Users className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-lg sm:text-xl font-bold tracking-tight text-foreground truncate">Pelanggan</h1>
                <button
                  type="button"
                  onClick={reset}
                  title="Buka Panduan Pelanggan"
                  aria-label="Buka panduan pelanggan"
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-emerald-600"
                >
                  <HelpCircle className="h-4 w-4" />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <p className="text-xs text-muted-foreground mt-0.5 truncate" aria-live="polite">
                  {loadError ? "Jumlah data belum tersedia" : `${filteredContacts.length} data pelanggan${debouncedSearch || statusFilter !== "ALL" ? " ditemukan" : " terdaftar"}`}
                </p>
                {usingDemoSamples && <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-medium text-sky-800 dark:bg-sky-950/50 dark:text-sky-200">Contoh demo</span>}
              </div>
            </div>
          </div>
          <div className="flex w-full sm:w-auto items-center gap-2">
            <Button size="sm" variant="outline" onClick={handleExportCsv} disabled={loading || loadError || exporting} className="h-11 sm:h-8 flex-1 sm:flex-none px-3 text-xs font-semibold gap-1.5 shadow-xs whitespace-nowrap">
              <Download className="h-3.5 w-3.5" />
              <span>{exporting ? "Mengekspor..." : "Unduh CSV"}</span>
            </Button>
            <Button size="sm" onClick={handleAddRow} disabled={loading || loadError} className="h-11 sm:h-8 flex-1 sm:flex-none px-3 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs gap-1.5 whitespace-nowrap">
              <Plus className="h-3.5 w-3.5" />
              <span>Tambah Pelanggan</span>
            </Button>
          </div>
        </div>

        {/* Search + filter chips DALAM header card, tanpa gap ekstra */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={searchInput}
              onChange={(e) => handleSearchChange(e.target.value)}
              aria-label="Cari pelanggan"
              placeholder="Cari nama, nomor, produk, atau catatan..."
              className="pl-8 h-11 sm:h-8 text-base sm:text-xs bg-background border rounded-lg"
            />
          </div>
          <div className="flex w-full flex-wrap items-center gap-1">
            {[
              { key: "ALL", label: "Semua" },
              { key: "HOT", label: "Hot Lead" },
              { key: "Follow-Up", label: "Follow-Up" },
              { key: "Survey", label: "Survey" },
              { key: "SLIK", label: "SLIK" },
              { key: "Booking", label: "Booking" },
              { key: "Closing", label: "Closing" },
            ].map((tab) => (
              <button
                key={tab.key}
                type="button"
                aria-pressed={statusFilter === tab.key}
                onClick={() => { setPage(1); setStatusFilter(tab.key); }}
                className={cn(
                  "inline-flex min-h-11 sm:min-h-7 px-2.5 py-1 rounded-md text-xs font-medium border transition-colors shrink-0 items-center justify-center gap-1",
                  statusFilter === tab.key
                    ? tab.key === "HOT"
                      ? "bg-red-600 text-white border-red-600 shadow-xs"
                      : "bg-emerald-600 text-white border-emerald-600 shadow-xs"
                    : tab.key === "HOT"
                    ? "bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900 hover:bg-red-100"
                    : "bg-transparent text-muted-foreground border-border hover:bg-muted/70"
                )}
              >
                {tab.key === "HOT" && <Flame className="h-3 w-3" />}
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {exportError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
          <span>Ekspor gagal. Data yang terlihat belum diunduh.</span>
          <Button size="sm" variant="outline" disabled={exporting} onClick={handleExportCsv}>Coba ekspor lagi</Button>
        </div>
      )}

      {saveError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
          <span>Perubahan pelanggan gagal disimpan. Data yang tersimpan sedang dimuat ulang.</span>
          <Button size="sm" variant="outline" onClick={() => void fetchContacts()}>
            Coba muat ulang
          </Button>
        </div>
      )}

      {!seen && (
        <MenuGuideBanner
          title="Buku Kontak & Lead Pelanggan"
          description="Semua kontak yang pernah chat ke WhatsApp tersimpan otomatis di sini, lengkap dengan catatan prospek, status deal, dan riwayat interaksi."
          actionLabel="Tambah pelanggan baru"
          onAction={handleAddRow}
          onClose={markSeen}
          className="mb-2 shrink-0 p-2 sm:p-4"
          descriptionClassName="line-clamp-2 sm:line-clamp-none"
          mobileTouchTargets
        />
      )}

      {/* Main Container: Tabel mengisi seluruh div tanpa gap / padding padding internal */}
      <div data-motion="panel" className="rounded-xl border bg-card flex-1 flex flex-col min-h-[20rem] lg:min-h-0 overflow-hidden shadow-xs">
        <div className="flex-1 min-h-0 overflow-auto">
          {loading ? (
            <div className="p-4 space-y-3">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="flex items-center gap-3 p-3 rounded-lg border">
                  <Skeleton className="h-6 w-8" />
                  <Skeleton className="h-6 w-36" />
                  <Skeleton className="h-6 w-28" />
                  <Skeleton className="h-6 w-32" />
                  <Skeleton className="h-6 w-24" />
                  <Skeleton className="h-6 flex-1" />
                </div>
              ))}
            </div>
          ) : loadError ? (
            <div role="alert" className="flex flex-col items-center justify-center py-16 px-4 text-center">
              <div className="h-14 w-14 rounded-2xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 grid place-items-center mb-3">
                <FileSpreadsheet className="h-7 w-7" />
              </div>
              <h4 className="text-sm font-semibold text-foreground">Data pelanggan gagal dimuat</h4>
              <p className="text-xs text-muted-foreground max-w-sm mt-1 mb-4">
                Coba lagi untuk mengambil data terbaru. Daftar kosong tidak akan ditampilkan sebagai hasil yang valid.
              </p>
              <Button size="sm" variant="outline" onClick={() => { setLoading(true); setLoadError(false); void fetchContacts(); }}>
                Coba lagi
              </Button>
            </div>
          ) : filteredContacts.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 sm:py-16 px-4 text-center">
              <div className="h-14 w-14 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 grid place-items-center mb-3">
                <FileSpreadsheet className="h-7 w-7" />
              </div>
              <h4 className="text-sm font-semibold text-foreground">
                {debouncedSearch || statusFilter !== "ALL" ? "Tidak Ada Pelanggan yang Cocok" : "Belum Ada Data Pelanggan"}
              </h4>
              <p className="text-xs text-muted-foreground max-w-sm mt-1 mb-4">
                {debouncedSearch || statusFilter !== "ALL"
                  ? "Ubah kata pencarian atau filter status untuk melihat hasil lain."
                  : "Setiap percakapan pelanggan di WhatsApp akan tercatat otomatis di sini."}
              </p>
              {debouncedSearch || statusFilter !== "ALL" ? (
                <Button size="sm" variant="outline" className="min-h-11" onClick={() => { setPage(1); setSearchInput(""); setDebouncedSearch(""); setStatusFilter("ALL"); }}>
                  Hapus filter
                </Button>
              ) : (
                <Button size="sm" onClick={handleAddRow} className="min-h-11 bg-emerald-600 hover:bg-emerald-700 text-white text-xs gap-1.5">
                  <Plus className="h-3.5 w-3.5" /> Tambah Pelanggan Pertama
                </Button>
              )}
            </div>
          ) : (
            <>
              {/* ── DESKTOP TABLE ── */}
              <div className="hidden md:block w-full overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse table-fixed">
                  <colgroup>
                    <col style={{ width: "48px" }} />
                    <col style={{ width: "170px" }} />
                    <col style={{ width: "140px" }} />
                    <col style={{ width: "170px" }} />
                    <col style={{ width: "120px" }} />
                    <col style={{ width: "130px" }} />
                    <col style={{ width: "145px" }} />
                    <col style={{ minWidth: "220px" }} />
                    <col style={{ width: "96px" }} />
                  </colgroup>
                  <thead className="sticky top-0 z-10 bg-muted/60 backdrop-blur-xs border-b text-muted-foreground">
                    <tr className="divide-x divide-border font-semibold text-[11px]">
                      <th style={{ width: "48px" }} className="py-2.5 px-2 text-center shrink-0">No.</th>
                      <th style={{ width: "170px" }} className="py-2.5 px-3 shrink-0">Nama Pelanggan</th>
                      <th style={{ width: "140px" }} className="py-2.5 px-3 shrink-0">No. WhatsApp</th>
                      <th style={{ width: "170px" }} className="py-2.5 px-3 shrink-0">
                        <div className="flex items-center gap-1">Produk Diminati <ChevronDown className="h-3 w-3 opacity-50 shrink-0" /></div>
                      </th>
                      <th style={{ width: "120px" }} className="py-2.5 px-3 shrink-0">
                        <div className="flex items-center gap-1">Varian <ChevronDown className="h-3 w-3 opacity-50 shrink-0" /></div>
                      </th>
                      <th style={{ width: "130px" }} className="py-2.5 px-3 text-right shrink-0">Harga (Rp)</th>
                      <th style={{ width: "145px" }} className="py-2.5 px-3 shrink-0">
                        <div className="flex items-center gap-1">Status <ChevronDown className="h-3 w-3 opacity-50 shrink-0" /></div>
                      </th>
                      <th className="py-2.5 px-3">Catatan</th>
                      <th style={{ width: "96px" }} className="py-2.5 px-2 text-center shrink-0">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {visibleContacts.map((c, index) => {
                      const selectedPerumahan = c.metadata?.perumahan ?? "";
                      const cluster = perumahanCatalog.find((p) => p.name === selectedPerumahan);
                      const unitTypes = cluster?.types ?? [];
                      const selectedTipe = c.metadata?.tipeUnit ?? "";
                      const cleanPhone = (c.phone ?? "")
                        .replace(/@(c\.us|s\.whatsapp\.net|lid|broadcast)$/i, "")
                        .replace(/^\+/, "");

                      return (
                        <tr key={c.id} className="group transition-colors divide-x divide-border hover:bg-muted/40">
                          <td style={{ width: "48px", maxWidth: "48px" }} className="py-2 px-2 text-center text-muted-foreground align-middle overflow-hidden">{(currentPage - 1) * CONTACTS_PAGE_SIZE + index + 1}</td>

                          <td style={{ width: "170px", maxWidth: "170px" }} className="py-1 px-2 overflow-hidden align-middle">
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                value={c.name ?? ""}
                                onChange={(e) => handleFieldChange(c.id, "name", e.target.value)}
                                placeholder="Nama pelanggan..."
                                className="w-full bg-transparent px-2 py-1 rounded text-xs font-medium border border-transparent hover:border-border focus:border-emerald-500 focus:bg-background outline-none transition-colors"
                              />
                              {c.metadata?.leadScore === "HOT" && (
                                <span
                                  title={`Hot Lead: ${c.metadata?.hotTriggerReason || "Minat kuat"}`}
                                  className="shrink-0 inline-flex items-center justify-center rounded-full bg-red-100 dark:bg-red-950/60 p-1 text-red-600 dark:text-red-400"
                                >
                                  <Flame className="h-3 w-3" />
                                </span>
                              )}
                            </div>
                          </td>

                          <td style={{ width: "140px", maxWidth: "140px" }} className="py-1 px-2 overflow-hidden align-middle">
                            <input
                              type="text"
                              value={cleanPhone}
                              onChange={(e) => handleFieldChange(c.id, "phone", e.target.value)}
                              placeholder="08xxxxxxxxxx"
                              className="w-full bg-transparent px-2 py-1 rounded text-xs font-mono border border-transparent hover:border-border focus:border-emerald-500 focus:bg-background outline-none transition-colors"
                            />
                          </td>

                          <td style={{ width: "170px", maxWidth: "170px" }} className="py-1 px-1 overflow-hidden align-middle">
                            <CellSelect
                              value={selectedPerumahan}
                              options={perumahanCatalog.map((p) => ({ value: p.name, label: p.name }))}
                              onValueChange={(v) => handlePerumahanSelect(c.id, v)}
                            />
                          </td>

                          <td style={{ width: "120px", maxWidth: "120px" }} className="py-1 px-1 overflow-hidden align-middle">
                            <CellSelect
                              value={selectedTipe}
                              options={unitTypes.map((t) => ({ value: t.name, label: t.name }))}
                              onValueChange={(v) => handleTipeUnitSelect(c.id, selectedPerumahan, v)}
                            />
                          </td>

                          <td style={{ width: "130px", maxWidth: "130px" }} className="py-1 px-2 overflow-hidden align-middle">
                            <input
                              type="text"
                              value={formatRupiah(c.metadata?.hargaUnit)}
                              onChange={(e) => handleFieldChange(c.id, "metadata.hargaUnit", parseRupiahNumber(e.target.value))}
                              placeholder="0"
                              className="w-full text-right bg-transparent px-2 py-1 rounded text-xs font-mono border border-transparent hover:border-border focus:border-emerald-500 focus:bg-background outline-none transition-colors"
                            />
                          </td>

                          <td style={{ width: "145px", maxWidth: "145px" }} className="py-1 px-1 overflow-hidden align-middle">
                            <CellSelect
                              value={c.status ?? "Follow-Up"}
                              options={PROSPECT_STATUS_OPTIONS}
                              onValueChange={(v) => handleFieldChange(c.id, "status", v)}
                            />
                          </td>

                          <td className="py-1 px-2 align-middle">
                            <textarea
                              value={c.notes ?? ""}
                              onChange={(e) => handleFieldChange(c.id, "notes", e.target.value)}
                              placeholder="Catatan kebutuhan..."
                              rows={2}
                              className="w-full min-h-[2.5rem] bg-transparent px-2 py-1 rounded text-xs leading-relaxed border border-transparent hover:border-border focus:border-emerald-500 focus:bg-background outline-none resize-none transition-colors"
                            />
                          </td>

                          <td style={{ width: "96px", maxWidth: "96px" }} className="py-1 px-1 text-center align-middle overflow-hidden">
                            <div className="flex items-center justify-center gap-1">
                              <Button
                                variant="ghost" size="icon"
                                className="h-7 w-7 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                                title="Buka percakapan WhatsApp"
                                onClick={() => { if (c.conversations?.[0]?.id) setActiveContactId(c.conversations[0].id); setView("chatbot"); }}
                              >
                                <MessageCircle className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                variant="ghost" size="icon"
                                className="h-7 w-7 text-muted-foreground hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                                title="Lihat riwayat status & log catatan lengkap"
                                onClick={() => setSelectedLogContact(c)}
                              >
                                <History className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                variant="ghost" size="icon"
                                className="h-7 w-7 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                                title="Hapus baris"
                                onClick={() => handleDeleteRow(c.id)}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* ── MOBILE CARDS ── */}
              <div className="md:hidden divide-y divide-border">
                {visibleContacts.map((c, idx) => {
                  const selectedPerumahan = c.metadata?.perumahan ?? "";
                  const cluster = perumahanCatalog.find((p) => p.name === selectedPerumahan);
                  const unitTypes = cluster?.types ?? [];
                  const selectedTipe = c.metadata?.tipeUnit ?? "";
                  const cleanPhone = (c.phone ?? "")
                    .replace(/@(c\.us|s\.whatsapp\.net|lid|broadcast)$/i, "")
                    .replace(/^\+/, "");

                  return (
                    <div key={c.id} className="p-3.5 space-y-3 bg-card">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span className="h-6 w-6 rounded-full bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold grid place-items-center shrink-0">
                            {(currentPage - 1) * CONTACTS_PAGE_SIZE + idx + 1}
                          </span>
                          <input
                            aria-label={`Nama pelanggan ${c.name || "tanpa nama"}`}
                            type="text"
                            value={c.name ?? ""}
                            onChange={(e) => handleFieldChange(c.id, "name", e.target.value)}
                            placeholder="Nama pelanggan..."
                            className="min-w-0 flex-1 min-h-11 text-base font-bold text-foreground bg-transparent border-b border-dashed border-border focus:border-emerald-500 outline-none"
                          />
                        </div>
                        <div className="flex items-center gap-1">
                          <Button variant="ghost" size="icon" aria-label={`Buka percakapan WhatsApp ${c.name}`} className="h-11 w-11 shrink-0 text-emerald-600"
                            onClick={() => { if (c.conversations?.[0]?.id) setActiveContactId(c.conversations[0].id); setView("chatbot"); }}>
                            <MessageCircle className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="icon" aria-label={`Hapus ${c.name}`} className="h-11 w-11 shrink-0 text-rose-500" onClick={() => handleDeleteRow(c.id)}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-muted-foreground w-24 shrink-0 flex items-center gap-1">
                          <Phone className="h-3 w-3" /> No. WhatsApp:
                        </span>
                        <input
                          aria-label={`Nomor WhatsApp ${c.name}`}
                          type="text"
                          value={cleanPhone}
                          onChange={(e) => handleFieldChange(c.id, "phone", e.target.value)}
                          placeholder="08xxxxxxxxxx"
                          className="min-w-0 flex-1 min-h-11 font-mono text-base bg-muted/30 px-2 py-1 rounded border border-border"
                        />
                      </div>

                      <MobileCellSelect
                        label="Produk Diminati"
                        value={selectedPerumahan}
                        options={perumahanCatalog.map((p) => ({ value: p.name, label: p.name }))}
                        onValueChange={(v) => handlePerumahanSelect(c.id, v)}
                      />

                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <span className="text-[10px] text-muted-foreground font-medium">Varian:</span>
                          <Select
                            value={c.metadata?.tipeUnit ?? unitTypes[0]?.name ?? ""}
                            onValueChange={(v) => handleTipeUnitSelect(c.id, selectedPerumahan, v)}
                          >
                            <SelectTrigger size="sm" aria-label="Varian unit" className="min-h-11 text-base w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent className="text-xs">
                              {unitTypes.map((t) => (
                                <SelectItem key={t.name} value={t.name} className="text-xs">{t.name}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1">
                          <span className="text-[10px] text-muted-foreground font-medium">Harga (Rp):</span>
                          <input
                            aria-label={`Harga unit ${c.name}`}
                            type="text"
                            value={formatRupiah(c.metadata?.hargaUnit)}
                            onChange={(e) => handleFieldChange(c.id, "metadata.hargaUnit", parseRupiahNumber(e.target.value))}
                            placeholder="0"
                            className="w-full min-h-11 text-base font-mono bg-muted/30 px-2 py-1 rounded border border-border"
                          />
                        </div>
                      </div>

                      <MobileCellSelect
                        label="Status"
                        value={c.status ?? "Follow-Up"}
                        options={PROSPECT_STATUS_OPTIONS}
                        onValueChange={(v) => handleFieldChange(c.id, "status", v)}
                      />

                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] text-muted-foreground font-medium">Catatan:</span>
                          <button
                            type="button"
                            onClick={() => setSelectedLogContact(c)}
                            className="inline-flex min-h-11 items-center gap-1 px-2 text-[11px] font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                          >
                            <History className="h-3 w-3" />
                            Riwayat Status
                          </button>
                        </div>
                        <textarea
                          aria-label={`Catatan pelanggan ${c.name}`}
                          rows={2}
                          value={getLatestNote(c.notes)}
                          onChange={(e) => handleFieldChange(c.id, "notes", e.target.value)}
                          placeholder="Catatan kebutuhan pelanggan..."
                          className="w-full min-h-11 text-base bg-muted/20 px-2.5 py-1.5 rounded-lg border border-border leading-relaxed resize-none outline-none"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>

      {!loading && !loadError && filteredContacts.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 rounded-xl border bg-card px-3 py-2 text-xs">
          <span className="text-muted-foreground">
            Menampilkan {(currentPage - 1) * CONTACTS_PAGE_SIZE + 1}–{Math.min(currentPage * CONTACTS_PAGE_SIZE, filteredContacts.length)} dari {filteredContacts.length}
          </span>
          <div className="flex w-full sm:w-auto items-center justify-between sm:justify-end gap-2">
            <Button variant="outline" size="sm" disabled={currentPage <= 1 || loading} className="min-h-11 sm:min-h-8" onClick={() => setPage((current) => Math.max(1, Math.min(current, pageCount) - 1))}>
              Sebelumnya
            </Button>
            <span aria-live="polite">Halaman {currentPage} dari {pageCount}</span>
            <Button variant="outline" size="sm" disabled={currentPage >= pageCount || loading} className="min-h-11 sm:min-h-8" onClick={() => setPage((current) => Math.min(pageCount, Math.min(current, pageCount) + 1))}>
              Berikutnya
            </Button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!deleteConfirmId}
        onOpenChange={(open) => !open && setDeleteConfirmId(null)}
        title="Hapus Data Pelanggan"
        description="Apakah Anda yakin ingin menghapus baris data pelanggan ini? Tindakan ini tidak dapat dibatalkan."
        confirmLabel="Ya, Hapus"
        onConfirm={executeDeleteRow}
      />

      {/* Modal Dialog Riwayat Log Status & Catatan */}
      <Dialog open={Boolean(selectedLogContact)} onOpenChange={(open) => !open && setSelectedLogContact(null)}>
        <DialogContent className="max-w-md sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <History className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              Riwayat Status & Catatan Prospek
            </DialogTitle>
            <DialogDescription className="text-xs">
              {selectedLogContact?.name || "Pelanggan"} • {(selectedLogContact?.phone || "").replace(/@(c\.us|s\.whatsapp\.net|lid|broadcast)$/i, "").replace(/^\+/, "")}
            </DialogDescription>
          </DialogHeader>

          <div className="mt-2 space-y-3 max-h-[60vh] overflow-y-auto pr-1">
            {selectedLogContact && getContactStatusLogs(selectedLogContact).map((log, idx) => (
              <div key={idx} className="relative pl-6 pb-3 border-l-2 border-emerald-500/30 last:border-transparent last:pb-0">
                <div className="absolute -left-[7px] top-0.5 h-3 w-3 rounded-full bg-emerald-500 ring-4 ring-background" />
                <div className="space-y-1.5 bg-muted/40 p-3 rounded-lg border border-border/60">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300">
                      {log.status}
                    </span>
                    <span className="text-[11px] text-muted-foreground flex items-center gap-1 font-mono">
                      <Clock className="h-3 w-3" />
                      {formatLogTimestamp(log.timestamp)}
                    </span>
                  </div>
                  <p className="text-xs text-foreground leading-relaxed pt-0.5 whitespace-pre-wrap">
                    {log.notes || "Tidak ada catatan pada fase ini."}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
