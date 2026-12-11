"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ShieldCheck,
  Search,
  Plus,
  RefreshCw,
  Smartphone,
  CheckCircle2,
  XCircle,
  Trash2,
  Loader2,
  Pencil,
  Wifi,
  WifiOff,
  Clock,
  Users,
  AlertTriangle,
} from "lucide-react";
import { toast } from "sonner";
import { useAppStore } from "@/lib/app-store";
import { useAuthStore } from "@/lib/auth-store";

const POSITION_PRESETS = [
  { value: "Staf", label: "Staf (Akses Pribadi)" },
  { value: "Leader", label: "Leader (Akses Pribadi)" },
  { value: "HRD", label: "HRD (Akses HR/Manajemen)" },
  { value: "HR Manager", label: "HR Manager (Akses HR/Manajemen)" },
  { value: "Manager", label: "Manager (Akses HR/Manajemen)" },
  { value: "Direktur", label: "Direktur (Akses HR/Manajemen)" },
  { value: "Owner", label: "Owner (Akses HR/Manajemen)" },
] as const;

const CUSTOM_POSITION_VALUE = "__custom__";

interface WhitelistItem {
  id: string;
  phone: string;
  employeeName: string;
  nik: string;
  department: string;
  position: string;
  isRegisteredOnWa: boolean;
  enabled: boolean;
  note: string | null;
  isHrOrManager?: boolean;
  lastActive: string;
  lastActiveAt?: string | null;
}

export function WaWhitelistPage() {
  const { setView } = useAppStore();
  const { user } = useAuthStore();

  const [whitelist, setWhitelist] = useState<WhitelistItem[]>([]);
  const [search, setSearch] = useState("");
  const [isSyncing, setIsSyncing] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [assistantSession, setAssistantSession] = useState<{
    name: string;
    status: string;
  } | null>(null);

  const loadWhitelist = async () => {
    setIsLoading(true);
    try {
      const res = await fetch("/api/v1/hris/whitelist");
      if (!res.ok) return;
      const json = await res.json();
      const payload = json?.data ?? json;
      const items = Array.isArray(payload?.items)
        ? payload.items
        : Array.isArray(payload)
          ? payload
          : [];
      setWhitelist(items);
    } catch {
      // ignore initial load error
    } finally {
      setIsLoading(false);
    }
  };

  const loadAssistantSession = async () => {
    try {
      const tenantQuery = user?.tenantId ? `?tenantId=${user.tenantId}` : "";
      const res = await fetch(`/api/v1/waha/instances${tenantQuery}`);
      if (!res.ok) return;
      const json = await res.json();
      const list: any[] = Array.isArray(json?.data)
        ? json.data
        : Array.isArray(json)
          ? json
          : [];
      const found = list.find((s) => String(s?.name || "").startsWith("asisten-"));
      if (found) {
        setAssistantSession({
          name: found.name,
          status: String(found.status || "offline").toLowerCase(),
        });
      }
    } catch {
      // ignore session status fetch error
    }
  };

  useEffect(() => {
    loadWhitelist();
    loadAssistantSession();
  }, [user?.tenantId]);

  // Modal Tambah Nomor Whitelist State
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [addForm, setAddForm] = useState({
    name: "",
    phone: "",
    position: "",
    note: "",
  });
  const [isCustomPosition, setIsCustomPosition] = useState(false);

  // Modal Edit Note State
  const [editingNoteItem, setEditingNoteItem] = useState<WhitelistItem | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  // Real-time live check di dalam Modal
  const [modalChecking, setModalChecking] = useState(false);
  const [modalWaStatus, setModalWaStatus] = useState<{
    checked: boolean;
    exists: boolean | null;
    message?: string;
  } | null>(null);
  const [confirmUnverifiedOpen, setConfirmUnverifiedOpen] = useState(false);
  const [isSavingAdd, setIsSavingAdd] = useState(false);

  const sanitizeNumber = (num: string) => {
    let clean = num.replace(/\D/g, "");
    if (clean.startsWith("0")) clean = "62" + clean.slice(1);
    return clean;
  };

  const triggerLiveCheck = async (rawPhone: string) => {
    const clean = sanitizeNumber(rawPhone);
    if (!clean || clean.length < 9) {
      setModalWaStatus({
        checked: true,
        exists: false,
        message: "Nomor terlalu pendek (minimal 9 digit)",
      });
      return;
    }

    setModalChecking(true);
    try {
      const res = await fetch(`/api/v1/waha/contacts/check-exists?phone=${clean}`, {
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const json = await res.json();
        const payload = json?.data !== undefined ? json.data : json;
        if (payload?.checked === false || payload?.exists === null) {
          setModalWaStatus({
            checked: false,
            exists: null,
            message:
              payload?.message ||
              "Sesi WhatsApp belum terhubung — pengecekan dilewati, nomor tetap dapat disimpan.",
          });
          return;
        }
        const isExists = Boolean(payload?.exists);
        setModalWaStatus({
          checked: true,
          exists: isExists,
          message: isExists
            ? "Terdaftar di WhatsApp (Nomor aktif & siap digunakan)"
            : "Tidak terdaftar di WhatsApp (Nomor belum memiliki akun WA)",
        });
      } else {
        setModalWaStatus({
          checked: false,
          exists: null,
          message: "Pengecekan WA tidak tersedia saat ini — nomor tetap dapat disimpan.",
        });
      }
    } catch {
      setModalWaStatus({
        checked: false,
        exists: null,
        message: "Server WhatsApp tidak merespons — nomor tetap dapat disimpan.",
      });
    } finally {
      setModalChecking(false);
    }
  };

  const checkTimerRef = useRef<any>(null);
  useEffect(() => {
    if (!isAddOpen) {
      setModalWaStatus(null);
      return;
    }

    const clean = sanitizeNumber(addForm.phone);
    if (!clean || clean.length < 10) {
      setModalWaStatus(null);
      return;
    }

    if (checkTimerRef.current) clearTimeout(checkTimerRef.current);
    checkTimerRef.current = setTimeout(() => {
      triggerLiveCheck(clean);
    }, 250);

    return () => {
      if (checkTimerRef.current) clearTimeout(checkTimerRef.current);
    };
  }, [addForm.phone, isAddOpen]);

  const handleToggle = async (id: string) => {
    const target = whitelist.find((item) => item.id === id);
    if (!target) return;
    const nextEnabled = !target.enabled;

    setWhitelist((prev) =>
      prev.map((item) => (item.id === id ? { ...item, enabled: nextEnabled } : item))
    );

    try {
      const res = await fetch(`/api/v1/hris/whitelist/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (!res.ok) throw new Error("Gagal mengubah status");
      toast.success(
        nextEnabled
          ? `${target.employeeName} diizinkan mengakses Asisten`
          : `${target.employeeName} diblokir dari Asisten`
      );
    } catch {
      setWhitelist((prev) =>
        prev.map((item) => (item.id === id ? { ...item, enabled: !nextEnabled } : item))
      );
      toast.error("Gagal memperbarui status whitelist");
    }
  };

  const handleDelete = async (id: string) => {
    const previous = whitelist;
    setWhitelist((prev) => prev.filter((item) => item.id !== id));
    try {
      const res = await fetch(`/api/v1/hris/whitelist/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Gagal menghapus");
      toast.success("Nomor dihapus dari whitelist");
    } catch {
      setWhitelist(previous);
      toast.error("Gagal menghapus nomor dari whitelist");
    }
  };

  const performSaveWhitelist = async () => {
    const clean = sanitizeNumber(addForm.phone);
    if (!clean || !addForm.name || !addForm.position) return;
    const isWa = modalWaStatus?.exists === false ? false : true;

    setIsSavingAdd(true);
    try {
      const res = await fetch("/api/v1/hris/whitelist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: clean,
          name: addForm.name,
          position: addForm.position,
          note: addForm.note.trim() || undefined,
          isRegisteredOnWa: isWa,
          enabled: true,
        }),
      });
      if (!res.ok) throw new Error("Gagal menyimpan whitelist");
      const json = await res.json();
      const saved: WhitelistItem = json?.data ?? json;
      setWhitelist((prev) => {
        const withoutDup = prev.filter((p) => p.id !== saved.id && p.phone !== saved.phone);
        return [saved, ...withoutDup];
      });
      setConfirmUnverifiedOpen(false);
      setIsAddOpen(false);
      setAddForm({
        name: "",
        phone: "",
        position: "",
        note: "",
      });
      setIsCustomPosition(false);
      setModalWaStatus(null);
      toast.success(`+${clean} (${addForm.name}) berhasil disimpan ke whitelist!`);
    } catch {
      toast.error("Gagal menambahkan nomor ke whitelist");
    } finally {
      setIsSavingAdd(false);
    }
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = sanitizeNumber(addForm.phone);
    if (!clean || !addForm.name || !addForm.position) {
      toast.error("Nomor WhatsApp, nama, dan jabatan wajib diisi");
      return;
    }

    if (modalWaStatus?.checked && modalWaStatus.exists === false) {
      setConfirmUnverifiedOpen(true);
      return;
    }

    await performSaveWhitelist();
  };

  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingNoteItem) return;
    setSavingNote(true);
    try {
      const res = await fetch(`/api/v1/hris/whitelist/${editingNoteItem.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: noteDraft }),
      });
      if (!res.ok) throw new Error("Gagal menyimpan catatan");
      const json = await res.json();
      const updated: WhitelistItem = json?.data ?? json;
      setWhitelist((prev) =>
        prev.map((item) => (item.id === editingNoteItem.id ? { ...item, note: updated.note } : item))
      );
      setEditingNoteItem(null);
      toast.success("Catatan whitelist diperbarui");
    } catch {
      toast.error("Gagal memperbarui catatan");
    } finally {
      setSavingNote(false);
    }
  };

  const filtered = whitelist.filter((w) => {
    const q = search.toLowerCase();
    return (
      w.employeeName.toLowerCase().includes(q) ||
      w.phone.includes(search) ||
      w.position.toLowerCase().includes(q) ||
      (w.note || "").toLowerCase().includes(q)
    );
  });

  const activeCount = useMemo(() => whitelist.filter((w) => w.enabled).length, [whitelist]);
  const hrCount = useMemo(() => whitelist.filter((w) => w.isHrOrManager).length, [whitelist]);
  const staffCount = whitelist.length - hrCount;

  const latestAccess = useMemo(() => {
    const withTime = whitelist
      .filter((w) => w.lastActiveAt)
      .sort(
        (a, b) =>
          new Date(b.lastActiveAt!).getTime() - new Date(a.lastActiveAt!).getTime()
      );
    return withTime[0] || null;
  }, [whitelist]);

  const isWaConnected = assistantSession?.status === "working";

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2.5">
            <ShieldCheck className="h-6 w-6 text-emerald-600" />
            Whitelist Nomor WhatsApp (Asisten)
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Asisten AI HR & Finance hanya akan melayani query dari nomor WhatsApp yang tercatat dan aktif di whitelist ini.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              setIsSyncing(true);
              try {
                const res = await fetch("/api/v1/hris/whitelist/sync", { method: "POST" });
                const json = await res.json();
                const payload = json?.data ?? json;
                const items = Array.isArray(payload?.items) ? payload.items : [];
                if (items.length > 0) {
                  setWhitelist(items);
                  toast.success(
                    `${payload?.syncedCount ?? items.length} nomor karyawan berhasil disinkronkan ke whitelist!`
                  );
                } else {
                  toast.error("Tidak ada data karyawan dengan nomor WhatsApp dari HRIS.");
                }
              } catch {
                toast.error("Gagal menyinkronkan data karyawan dari HRIS.");
              } finally {
                setIsSyncing(false);
              }
            }}
            disabled={isSyncing}
            className="gap-2 text-xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? "animate-spin" : ""}`} />
            Sinkron Data Karyawan
          </Button>
          <Button
            size="sm"
            onClick={() => {
              setModalWaStatus(null);
              setIsAddOpen(true);
            }}
            className="gap-1.5 text-xs"
          >
            <Plus className="h-3.5 w-3.5" /> Tambah Nomor
          </Button>
        </div>
      </div>

      {/* Useful Info Cards (3 focused cards) */}
      <div data-motion="group" className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <Card className="bg-card/50 shadow-xs">
          <CardContent className="p-4 flex items-start justify-between gap-3">
            <div>
              <p className="text-xs text-muted-foreground font-medium">Akses Asisten Aktif</p>
              <p className="text-xl font-bold text-foreground mt-1">
                {activeCount}{" "}
                <span className="text-sm font-normal text-muted-foreground">
                  / {whitelist.length} Nomor
                </span>
              </p>
              <p className="text-[11px] text-muted-foreground mt-1">
                {hrCount} HR/Manager · {staffCount} Staf
              </p>
            </div>
            <div className="h-9 w-9 rounded-lg bg-emerald-500/10 text-emerald-600 flex items-center justify-center shrink-0">
              <Users className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card className="bg-card/50 shadow-xs">
          <CardContent className="p-4 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground font-medium">Koneksi WA Asisten</p>
              <p
                className={`text-base font-bold mt-1 flex items-center gap-1.5 ${
                  isWaConnected ? "text-emerald-600" : "text-amber-600"
                }`}
              >
                {isWaConnected ? "Terhubung (Online)" : "Belum Terhubung"}
              </p>
              <p className="text-[11px] text-muted-foreground mt-1 truncate">
                {isWaConnected
                  ? `Sesi: ${assistantSession?.name}`
                  : "Scan QR Asisten di Pengaturan agar WA aktif"}
              </p>
            </div>
            {isWaConnected ? (
              <div className="h-9 w-9 rounded-lg bg-emerald-500/10 text-emerald-600 flex items-center justify-center shrink-0">
                <Wifi className="h-4 w-4" />
              </div>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setView("settings")}
                className="h-8 text-[11px] shrink-0 gap-1"
              >
                <WifiOff className="h-3.5 w-3.5 text-amber-600" />
                Hubungkan
              </Button>
            )}
          </CardContent>
        </Card>

        <Card className="bg-card/50 shadow-xs">
          <CardContent className="p-4 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground font-medium">Aktivitas Terakhir</p>
              <p className="text-base font-bold text-foreground mt-1 truncate">
                {latestAccess ? latestAccess.employeeName : "Belum Ada Akses"}
              </p>
              <p className="text-[11px] text-muted-foreground mt-1 truncate">
                {latestAccess
                  ? `${latestAccess.lastActive} (+${latestAccess.phone})`
                  : "Menunggu pesan pertama dari whitelist"}
              </p>
            </div>
            <div className="h-9 w-9 rounded-lg bg-emerald-500/10 text-emerald-600 flex items-center justify-center shrink-0">
              <Clock className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Whitelist Table (Ringkas: Nomor WA, Nama, Jabatan, Terakhir Akses, Note, Aksi) */}
      <Card data-motion="panel" className="border border-border/80 shadow-xs overflow-hidden">
        <div className="p-4 border-b border-border/60 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Cari nomor WhatsApp, nama, jabatan, atau note..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 text-xs"
            />
          </div>
          <div className="text-xs text-muted-foreground">
            Menampilkan <strong>{filtered.length}</strong> nomor
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-muted/50 border-b border-border/60 text-muted-foreground font-medium">
              <tr>
                <th className="py-3 px-4">Nomor WhatsApp</th>
                <th className="py-3 px-4">Nama</th>
                <th className="py-3 px-4">Jabatan</th>
                <th className="py-3 px-4">Terakhir Akses</th>
                <th className="py-3 px-4">Note</th>
                <th className="py-3 px-4 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {isLoading ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-muted-foreground">
                    Memuat daftar whitelist...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-muted-foreground">
                    Belum ada nomor di whitelist. Klik &ldquo;Sinkron Data Karyawan&rdquo; atau &ldquo;Tambah Nomor&rdquo;.
                  </td>
                </tr>
              ) : (
                filtered.map((w) => (
                  <tr key={w.id} className="hover:bg-muted/30 transition-colors">
                    <td className="py-3 px-4">
                      <span className="font-mono font-semibold text-foreground">+{w.phone}</span>
                    </td>

                    <td className="py-3 px-4">
                      <p className="font-semibold text-foreground">{w.employeeName}</p>
                    </td>

                    <td className="py-3 px-4">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-medium text-foreground bg-muted/60 px-2 py-0.5 rounded border border-border/50 text-[11px]">
                          {w.position}
                        </span>
                        {w.isHrOrManager && (
                          <Badge variant="default" className="text-[9px] px-1.5 py-0">
                            HR/Mgr
                          </Badge>
                        )}
                      </div>
                    </td>

                    <td className="py-3 px-4 text-muted-foreground font-mono text-[11px]">
                      {w.lastActive}
                    </td>

                    <td className="py-3 px-4 max-w-[240px]">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`text-[11px] truncate ${
                            w.note ? "text-foreground" : "text-muted-foreground/60 italic"
                          }`}
                          title={w.note || undefined}
                        >
                          {w.note || "—"}
                        </span>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 text-muted-foreground hover:text-foreground shrink-0"
                          onClick={() => {
                            setEditingNoteItem(w);
                            setNoteDraft(w.note || "");
                          }}
                          title="Edit Note"
                        >
                          <Pencil className="h-3 w-3" />
                        </Button>
                      </div>
                    </td>

                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center justify-end gap-2">
                        <Switch
                          checked={w.enabled}
                          onCheckedChange={() => handleToggle(w.id)}
                          aria-label={`Toggle izin ${w.employeeName}`}
                        />
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-muted-foreground hover:text-destructive"
                          onClick={() => handleDelete(w.id)}
                          title="Hapus dari Whitelist"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Modal Tambah Nomor Whitelist */}
      <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
        <DialogContent className="sm:max-w-[440px]">
          <form onSubmit={handleAddSubmit}>
            <DialogHeader>
              <DialogTitle>Tambah Nomor ke Whitelist</DialogTitle>
              <DialogDescription className="text-xs">
                Masukkan nomor WhatsApp staf yang diizinkan berinteraksi dengan Asisten AI.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3.5 py-3 text-xs">
              <div className="space-y-1.5">
                <Label className="text-xs">Nomor WhatsApp</Label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Smartphone className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                    <Input
                      placeholder="Contoh: 08123456789 atau 628123456789"
                      value={addForm.phone}
                      onChange={(e) => setAddForm({ ...addForm, phone: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          triggerLiveCheck(addForm.phone);
                        }
                      }}
                      className="text-xs font-mono pl-9"
                      required
                    />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => triggerLiveCheck(addForm.phone)}
                    disabled={modalChecking || !addForm.phone.trim()}
                    className="text-xs shrink-0 h-9"
                  >
                    {modalChecking ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600" />
                    ) : (
                      "Cek WA"
                    )}
                  </Button>
                </div>

                {modalChecking && (
                  <p className="text-[11px] text-muted-foreground flex items-center gap-1.5 pt-0.5">
                    <Loader2 className="h-3 w-3 animate-spin text-emerald-600 shrink-0" />
                    Memeriksa ke server WhatsApp...
                  </p>
                )}

                {!modalChecking && modalWaStatus && (
                  <div
                    className={`flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1.5 rounded-md border mt-1 animate-in fade-in ${
                      modalWaStatus.exists === true
                        ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30"
                        : modalWaStatus.exists === false
                          ? "bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/30"
                          : "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30"
                    }`}
                  >
                    {modalWaStatus.exists === true ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    ) : modalWaStatus.exists === false ? (
                      <XCircle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                    )}
                    <span>{modalWaStatus.message}</span>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">Nama</Label>
                <Input
                  placeholder="Nama lengkap karyawan"
                  value={addForm.name}
                  onChange={(e) => setAddForm({ ...addForm, name: e.target.value })}
                  className="text-xs"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">Jabatan</Label>
                <Select
                  value={isCustomPosition ? CUSTOM_POSITION_VALUE : addForm.position}
                  onValueChange={(val) => {
                    if (val === CUSTOM_POSITION_VALUE) {
                      setIsCustomPosition(true);
                      setAddForm({ ...addForm, position: "" });
                    } else {
                      setIsCustomPosition(false);
                      setAddForm({ ...addForm, position: val });
                    }
                  }}
                >
                  <SelectTrigger className="w-full text-xs">
                    <SelectValue placeholder="Pilih jabatan..." />
                  </SelectTrigger>
                  <SelectContent>
                    {POSITION_PRESETS.map((preset) => (
                      <SelectItem key={preset.value} value={preset.value} className="text-xs">
                        {preset.label}
                      </SelectItem>
                    ))}
                    <SelectItem value={CUSTOM_POSITION_VALUE} className="text-xs">
                      Lainnya (isi manual)
                    </SelectItem>
                  </SelectContent>
                </Select>
                {isCustomPosition && (
                  <Input
                    placeholder="Contoh: Senior Accountant, Staff IT"
                    value={addForm.position}
                    onChange={(e) => setAddForm({ ...addForm, position: e.target.value })}
                    className="text-xs mt-1.5"
                    required
                  />
                )}
                <p className="text-[11px] text-muted-foreground">
                  Hak akses HR/Manajemen pada Asisten WA tetap mengikuti jabatan karyawan di HRIS.
                </p>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">Note (Opsional)</Label>
                <Textarea
                  placeholder="Catatan tambahan, misal: PIC approval cuti cabang Jakarta"
                  value={addForm.note}
                  onChange={(e) => setAddForm({ ...addForm, note: e.target.value })}
                  className="text-xs min-h-[70px] resize-none"
                />
              </div>
            </div>

            <DialogFooter className="gap-2 sm:gap-0">
              <Button type="button" variant="outline" size="sm" onClick={() => setIsAddOpen(false)}>
                Batal
              </Button>
              <Button type="submit" size="sm">
                Simpan ke Whitelist
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal Konfirmasi In-App jika nomor tidak terdaftar di WhatsApp */}
      <Dialog open={confirmUnverifiedOpen} onOpenChange={setConfirmUnverifiedOpen}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
              Nomor Tidak Terdaftar di WhatsApp
            </DialogTitle>
            <DialogDescription className="text-xs leading-relaxed pt-1">
              Nomor <span className="font-mono font-semibold text-foreground">+{sanitizeNumber(addForm.phone)}</span> terdeteksi belum terdaftar di WhatsApp. Apakah Anda yakin tetap ingin menyimpannya ke whitelist?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setConfirmUnverifiedOpen(false)}
              disabled={isSavingAdd}
            >
              Batal
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={performSaveWhitelist}
              disabled={isSavingAdd}
            >
              {isSavingAdd ? "Menyimpan..." : "Tetap Simpan"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal Edit Note */}
      <Dialog
        open={Boolean(editingNoteItem)}
        onOpenChange={(open) => {
          if (!open) setEditingNoteItem(null);
        }}
      >
        <DialogContent className="sm:max-w-[400px]">
          <form onSubmit={handleSaveNote}>
            <DialogHeader>
              <DialogTitle>Note Whitelist</DialogTitle>
              <DialogDescription className="text-xs">
                Catatan opsional untuk {editingNoteItem?.employeeName} (+{editingNoteItem?.phone})
              </DialogDescription>
            </DialogHeader>
            <div className="py-3">
              <Textarea
                placeholder="Tambahkan catatan (kosongkan untuk menghapus note)..."
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                className="text-xs min-h-[90px]"
              />
            </div>
            <DialogFooter className="gap-2 sm:gap-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setEditingNoteItem(null)}
              >
                Batal
              </Button>
              <Button type="submit" size="sm" disabled={savingNote}>
                {savingNote ? "Menyimpan..." : "Simpan Note"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
