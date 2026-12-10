"use client";

import { useState, useEffect } from "react";
import { cn } from "@/lib/utils";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  Building2,
  Plus,
  Edit2,
  Users,
  MessageCircle,
  Bus,
  Grid3X3,
  Book,
  BellRing,
  Mail,
  Phone,
  Trash2,
  Eye,
  Lock,
  UserPlus,
  ArrowLeft,
  ArrowRight,
  Check,
  Search,
  KeyRound,
  Shield,
  ShieldCheck,
  Bot,
  Layers,
  Sparkles,
  SlidersHorizontal,
  Zap,
  Copy,
  Package,
} from "lucide-react";
import { toast } from "sonner";
import { menuForRole, ROLE_LABELS } from "@/lib/rbac";

// Daftar semua modul yang dapat diaktifkan per klien / akun
const AVAILABLE_MODULES = [
  { key: "chatbot", label: "Bot WhatsApp", icon: MessageCircle, desc: "Chatbot AI & live takeover" },
  { key: "products", label: "Katalog Produk", icon: Package, desc: "Katalog barang, harga, variasi & stok" },
  { key: "crm", label: "Pelanggan (CRM)", icon: Users, desc: "Manajemen kontak pelanggan" },
  { key: "knowledge", label: "Knowledge Base AI", icon: Book, desc: "Pelatihan dokumen untuk asisten AI" },
  { key: "followup", label: "Follow-Up Otomatis", icon: BellRing, desc: "Pengingat otomatis via WhatsApp" },
  { key: "availability", label: "Siteplan Properti", icon: Grid3X3, desc: "Denah blok unit kaveling/rumah" },
  { key: "bus_layout", label: "Denah Kursi Bus", icon: Bus, desc: "Visualisasi denah kursi 17 seats" },
];

export const PLAN_TIERS = [
  {
    key: "lite",
    name: "Lite - UMKM",
    price: 249000,
    priceLabel: "Rp 249.000/bln",
    yearlyPrice: 209000,
    yearlyPriceLabel: "Rp 209.000/bln",
    maxMau: 300,
    maxAiResponses: 1000,
    whatsappNumbers: 1,
    maxProjects: 1,
    maxUsers: 1,
    setupFee: 0,
    support: "Panduan & email",
    desc: "300 MAU · 1.000 AI · 1 WA · 1 Proyek · 1 User",
    badgeColor: "bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950 dark:text-amber-300",
  },
  {
    key: "bronze",
    name: "Bronze - Starter",
    price: 499000,
    priceLabel: "Rp 499.000/bln",
    yearlyPrice: 429000,
    yearlyPriceLabel: "Rp 429.000/bln",
    maxMau: 1000,
    maxAiResponses: 4000,
    whatsappNumbers: 1,
    maxProjects: 1,
    maxUsers: 3,
    setupFee: 500000,
    support: "WhatsApp, 2x24 jam",
    desc: "1.000 MAU · 4.000 AI · 1 WA · 1 Proyek · 3 User",
    badgeColor: "bg-slate-100 text-slate-800 border-slate-300 dark:bg-slate-900 dark:text-slate-300",
  },
  {
    key: "silver",
    name: "Silver - Pro",
    price: 999000,
    priceLabel: "Rp 999.000/bln",
    yearlyPrice: 849000,
    yearlyPriceLabel: "Rp 849.000/bln",
    maxMau: 2500,
    maxAiResponses: 10000,
    whatsappNumbers: 2,
    maxProjects: 3,
    maxUsers: 6,
    setupFee: 500000,
    support: "WhatsApp, 1x24 jam",
    desc: "2.500 MAU · 10.000 AI · 2 WA · 3 Proyek · 6 User",
    badgeColor: "bg-amber-50 text-amber-900 border-amber-400 dark:bg-amber-950/80 dark:text-amber-200",
  },
  {
    key: "gold",
    name: "Gold - Business",
    price: 1999000,
    priceLabel: "Rp 1.999.000/bln",
    yearlyPrice: 1699000,
    yearlyPriceLabel: "Rp 1.699.000/bln",
    maxMau: 6000,
    maxAiResponses: 24000,
    whatsappNumbers: 4,
    maxProjects: 8,
    maxUsers: 12,
    setupFee: 0,
    support: "Dedicated PIC + SLA 4 jam",
    desc: "6.000 MAU · 24.000 AI · 4 WA · 8 Proyek · 12 User",
    badgeColor: "bg-blue-100 text-blue-900 border-blue-400 dark:bg-blue-950 dark:text-blue-200",
  },
  {
    key: "enterprise",
    name: "Enterprise - Corporate",
    price: 0,
    priceLabel: "Kustom",
    yearlyPrice: 0,
    yearlyPriceLabel: "Kustom",
    maxMau: 25000,
    maxAiResponses: 100000,
    whatsappNumbers: 10,
    maxProjects: 25,
    maxUsers: 50,
    setupFee: 0,
    support: "Dedicated + SLA 2 jam",
    desc: "25.000 MAU · 100.000 AI · 10 WA · 25 Proyek · 50 User · POC 30 hari",
    badgeColor: "bg-slate-900 text-white border-slate-700 dark:bg-slate-800 dark:text-slate-200",
  },
  // ponytail: sentinel high value for unlimited developer mode
  {
    key: "developer",
    name: "Developer Mode (Internal)",
    price: 0,
    priceLabel: "Unlimited",
    yearlyPrice: 0,
    yearlyPriceLabel: "Unlimited",
    maxMau: 999999999,
    maxAiResponses: 999999999,
    whatsappNumbers: 999,
    maxProjects: 999,
    maxUsers: 999,
    setupFee: 0,
    support: "Internal Root Access",
    desc: "Akses internal root tanpa batas untuk perusahaan pemilik SaaS",
    badgeColor: "bg-emerald-950 text-emerald-200 border-emerald-500 dark:bg-emerald-900 dark:text-emerald-100",
  },
  {
    key: "custom",
    name: "Kustom",
    price: 0,
    priceLabel: "Kustom",
    yearlyPrice: 0,
    yearlyPriceLabel: "Kustom",
    maxMau: 1000,
    maxAiResponses: 10000,
    whatsappNumbers: 2,
    maxProjects: 3,
    maxUsers: 5,
    setupFee: 0,
    support: "Dedicated Support",
    desc: "Batas & kuota disesuaikan bebas secara manual",
    badgeColor: "bg-purple-100 text-purple-800 border-purple-300 dark:bg-purple-950 dark:text-purple-300",
  },
];

// ponytail: default fallback catalog agar modal langsung tampil tanpa blocking fetch
export const DEFAULT_TOPUP_CATALOG = [
  { key: "BOOSTER_S", category: "booster", name: "Booster S", mau: 500, ai: 2000, price: 160000, desc: "+500 MAU & +2.000 respons AI" },
  { key: "BOOSTER_M", category: "booster", name: "Booster M", mau: 1000, ai: 4000, price: 290000, desc: "+1.000 MAU & +4.000 respons AI" },
  { key: "BOOSTER_L", category: "booster", name: "Booster L", mau: 2500, ai: 10000, price: 650000, desc: "+2.500 MAU & +10.000 respons AI" },
  { key: "MAU_S", category: "mau", name: "Top-Up MAU S", mau: 500, ai: 0, price: 90000, desc: "+500 MAU sampai akhir bulan" },
  { key: "MAU_M", category: "mau", name: "Top-Up MAU M", mau: 1000, ai: 0, price: 150000, desc: "+1.000 MAU sampai akhir bulan" },
  { key: "MAU_L", category: "mau", name: "Top-Up MAU L", mau: 2500, ai: 0, price: 325000, desc: "+2.500 MAU sampai akhir bulan" },
  { key: "AI_S", category: "ai", name: "Top-Up AI S", mau: 0, ai: 1000, price: 60000, desc: "+1.000 respons AI (tidak hangus)" },
  { key: "AI_M", category: "ai", name: "Top-Up AI M", mau: 0, ai: 5000, price: 200000, desc: "+5.000 respons AI (tidak hangus)" },
  { key: "AI_L", category: "ai", name: "Top-Up AI L", mau: 0, ai: 10000, price: 400000, desc: "+10.000 respons AI (tidak hangus)" },
  { key: "ADDON_WA", category: "addon", name: "Tambah Nomor WhatsApp", whatsapp: 1, price: 150000, desc: "+1 slot nomor WhatsApp" },
  { key: "ADDON_USER", category: "addon", name: "Tambah User Staf", users: 1, price: 50000, desc: "+1 slot user staf" },
  { key: "ADDON_PROJECT", category: "addon", name: "Setup Proyek Tambahan", projects: 1, price: 500000, desc: "+1 slot proyek siteplan" },
];

function AccountSourceBadge({ authSource }: { authSource?: string | null }) {
  const sourceMap: Record<string, { label: string; className: string }> = {
    CONSOLE: {
      label: "Console",
      className: "border-blue-300 bg-blue-50 text-blue-800 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-200",
    },
    LEGACY_LOCAL: {
      label: "Database Chatbot",
      className: "border-slate-300 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200",
    },
    LOCAL_BYPASS: {
      label: "Database Chatbot · lokal khusus",
      className: "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200",
    },
  };
  const source = sourceMap[authSource ?? ""];

  return (
    <Badge variant="outline" className={`text-[10px] ${source?.className || ""}`}>
      {source?.label || "Belum diketahui"}
    </Badge>
  );
}

function TenantReadOnlyPreviewDialog({
  previewTarget,
  onClose,
}: {
  previewTarget: { client: any; user: any | null } | null;
  onClose: () => void;
}) {
  if (!previewTarget) return null;

  const { client, user } = previewTarget;
  const meta = (client?.metadata as any) || {};
  const enabledMenus: string[] = Array.isArray(meta.enabledMenus)
    ? meta.enabledMenus
    : ["chatbot", "products", "knowledge", "crm", "followup", "overview", "settings"];
  const userMenus: string[] = user
    ? Array.isArray(user.allowedMenus)
      ? user.allowedMenus
      : Array.isArray(meta?.userMenus?.[user.id])
        ? meta.userMenus[user.id]
        : enabledMenus
    : enabledMenus;
  const previewRole = String(user?.role || "manager").toLowerCase();
  const visibleSidebarMenus = menuForRole(previewRole, userMenus, {
    email: user?.email,
    name: user?.name,
    tenantId: client?.id,
  });
  const waInstances: any[] = Array.isArray(client?.whatsappInstances) ? client.whatsappInstances : [];
  const quota = client?.quota || {};

  return (
    <Dialog open={Boolean(previewTarget)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle className="flex items-center gap-2">
              <Eye className="h-5 w-5 text-emerald-600" />
              Pratinjau Tenant: {client?.name}
            </DialogTitle>
            <Badge
              variant="outline"
              className="text-[10px] font-bold uppercase bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-200 gap-1"
            >
              <Lock className="h-3 w-3" /> Read-Only Preview
            </Badge>
          </div>
          <DialogDescription className="text-xs">
            Tampilan pratinjau aman dari metadata yang tersedia untuk Superadmin tanpa mengubah sesi login.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-xs">
          {/* Explicit Read-Only Notice */}
          <div className="p-3 rounded-xl border border-amber-300 bg-amber-50/80 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
            <Lock className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-bold">Mode Pratinjau Read-Only (Sesi Superadmin Tetap Aktif)</p>
              <p className="opacity-90 leading-relaxed">
                Akun dan sesi Superadmin Anda tidak berubah. Mutasi data tenant, impersonasi auth, dan operasi tingkat pelanggan dinonaktifkan di pratinjau ini.
              </p>
            </div>
          </div>

          {/* Identity & Previewed Account */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Card className="p-3.5 space-y-2 bg-muted/20">
              <p className="font-bold text-foreground flex items-center gap-1.5">
                <Building2 className="h-4 w-4 text-emerald-600" /> Identitas Perusahaan
              </p>
              <div className="space-y-1 text-muted-foreground">
                <div className="flex justify-between gap-2">
                  <span>Nama:</span>
                  <span className="font-semibold text-foreground">{client?.name}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span>Kategori:</span>
                  <span className="capitalize font-semibold text-foreground">{client?.category || "general"}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span>Tenant ID:</span>
                  <span className="font-mono text-[11px] text-foreground">{client?.id}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span>No. WA Bisnis:</span>
                  <span className="font-mono text-foreground">{client?.phone || "-"}</span>
                </div>
              </div>
            </Card>

            <Card className="p-3.5 space-y-2 bg-muted/20">
              <p className="font-bold text-foreground flex items-center gap-1.5">
                <Users className="h-4 w-4 text-blue-600" /> Akun yang Dipratinjau
              </p>
              {user ? (
                <div className="space-y-1 text-muted-foreground">
                  <div className="flex justify-between gap-2">
                    <span>Nama:</span>
                    <span className="font-semibold text-foreground">{user.name || "-"}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Email:</span>
                    <span className="font-mono text-foreground">{user.email}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Peran:</span>
                    <span className="font-semibold text-foreground">
                      {ROLE_LABELS[previewRole] || user.role || "manager"}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Sumber akun:</span>
                    <AccountSourceBadge authSource={user.authSource} />
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Status:</span>
                    <Badge variant="outline" className="text-[10px]">
                      {typeof user.isActive === "boolean"
                        ? user.isActive
                          ? "Aktif"
                          : "Nonaktif"
                        : "Tidak diketahui"}
                    </Badge>
                  </div>
                </div>
              ) : (
                <p className="text-muted-foreground">
                  Belum ada akun staf terdaftar pada tenant ini; pratinjau menampilkan konfigurasi dasar tenant.
                </p>
              )}
            </Card>
          </div>

          {/* Quota & Usage Snapshot */}
          <Card className="p-3.5 space-y-2.5">
            <p className="font-bold text-foreground flex items-center gap-1.5">
              <Sparkles className="h-4 w-4 text-emerald-600" /> Ringkasan Paket &amp; Kuota (Read-Only)
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="p-2.5 rounded-lg border bg-muted/20">
                <span className="text-[10px] text-muted-foreground block">Paket</span>
                <span className="font-bold text-foreground">
                  {quota.plan ? quota.planName || quota.plan : "Tanpa Paket"}
                </span>
              </div>
              <div className="p-2.5 rounded-lg border bg-muted/20">
                <span className="text-[10px] text-muted-foreground block">MAU</span>
                <span className="font-mono font-bold text-foreground">
                  {(quota.mauUsed ?? 0).toLocaleString("id-ID")} / {(quota.maxMau ?? 0).toLocaleString("id-ID")}
                </span>
              </div>
              <div className="p-2.5 rounded-lg border bg-muted/20">
                <span className="text-[10px] text-muted-foreground block">Respons AI</span>
                <span className="font-mono font-bold text-foreground">
                  {(quota.aiResponsesUsed ?? 0).toLocaleString("id-ID")} / {(quota.maxAiResponses ?? 0).toLocaleString("id-ID")}
                </span>
              </div>
              <div className="p-2.5 rounded-lg border bg-muted/20">
                <span className="text-[10px] text-muted-foreground block">Entitas Tersimpan</span>
                <span className="font-mono font-bold text-foreground">
                  {(client?._count?.products ?? 0)} produk · {(client?._count?.knowledgeBases ?? 0)} KB
                </span>
              </div>
            </div>
          </Card>

          {/* Visible Menus Preview */}
          <Card className="p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="font-bold text-foreground flex items-center gap-1.5">
                <Shield className="h-4 w-4 text-indigo-600" /> Menu Sidebar yang Terlihat untuk Akun Ini
              </p>
              <Badge variant="secondary" className="text-[10px]">
                {visibleSidebarMenus.length} menu
              </Badge>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {visibleSidebarMenus.map((m) => (
                <Badge key={m.key} variant="outline" className="text-[11px] bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-300 text-emerald-800 dark:text-emerald-200">
                  {m.label}
                </Badge>
              ))}
            </div>
          </Card>

          {/* Bot & WhatsApp Read-Only Summary */}
          <Card className="p-3.5 space-y-2.5">
            <p className="font-bold text-foreground flex items-center gap-1.5">
              <Bot className="h-4 w-4 text-blue-600" /> Konfigurasi Asisten &amp; Sesi WhatsApp (Read-Only)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-muted-foreground">
              <div>
                <span className="text-[10px] block">Nama Agen Bot:</span>
                <span className="font-semibold text-foreground">{client?.agentName || "Asisten AI"}</span>
              </div>
              <div>
                <span className="text-[10px] block">Tone &amp; Karakter:</span>
                <span className="font-semibold text-foreground">{client?.agentTone || "-"}</span>
              </div>
            </div>
            {waInstances.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {waInstances.map((inst: any, idx: number) => (
                  <Badge key={inst.id || inst.instanceName || idx} variant="outline" className="font-mono text-[10px]">
                    {inst.instanceName}{inst.status ? ` (${inst.status})` : ""}
                  </Badge>
                ))}
              </div>
            )}
            {client?.systemPrompt && (
              <pre className="p-2.5 rounded-lg bg-muted/40 border text-[11px] font-mono whitespace-pre-wrap max-h-36 overflow-y-auto text-muted-foreground">
                {client.systemPrompt}
              </pre>
            )}
          </Card>
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>
            Tutup Pratinjau
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ClientsPage() {
  const [clients, setClients] = useState<any[]>([]);
  const [previewTarget, setPreviewTarget] = useState<{ client: any; user: any | null } | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [search, setSearch] = useState("");

  // State untuk Halaman Detail Klien (Master-Detail Pattern)
  const [selectedClient, setSelectedClient] = useState<any | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [deleteConfirmState, setDeleteConfirmState] = useState<{
    open: boolean;
    title: string;
    description: string;
    onConfirm: () => void;
  }>({
    open: false,
    title: "",
    description: "",
    onConfirm: () => {},
  });

  // Dialog Tambah Klien Baru
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [createdTrialInfo, setCreatedTrialInfo] = useState<{
    open: boolean;
    companyName: string;
    email: string;
    expiresAt: string;
    welcomeMessage: string;
  } | null>(null);
  const [addForm, setAddForm] = useState({
    companyName: "",
    category: "general",
    managerName: "",
    managerEmail: "",
    customFeatureNotes: "",
    // ponytail: menu default wajib klien baru: bot whatsapp, products, knowledge, pelanggan, follow up otomatis
    enabledMenus: ["chatbot", "products", "knowledge", "crm", "followup", "overview", "settings"],
  });

  // Dialog Edit Profil & Konfigurasi Klien
  const [isEditClientModalOpen, setIsEditClientModalOpen] = useState(false);
  const [editClientForm, setEditClientForm] = useState({
    name: "",
    category: "general",
    phone: "",
    address: "",
    agentName: "",
    agentTone: "",
    systemPrompt: "",
    wahaSessionName: "",
  });

  // Dialog Edit Hak Akses Menu Tenant Klien
  const [isEditMenusModalOpen, setIsEditMenusModalOpen] = useState(false);
  const [editMenus, setEditMenus] = useState<string[]>([]);
  const [editCategory, setEditCategory] = useState<string>("general");

  // Dialog Tambah Akun Staf Klien (beserta custom menu per-akun)
  const [isAddStaffOpen, setIsAddStaffOpen] = useState(false);
  const [staffForm, setStaffForm] = useState({
    name: "",
    email: "",
    password: "Password@123",
    role: "administrator",
    allowedMenus: [] as string[],
  });

  // Dialog Edit Akun Staf Klien (Ubah data, role, custom menu, & reset password)
  const [isEditStaffOpen, setIsEditStaffOpen] = useState(false);
  const [editingStaff, setEditingStaff] = useState<any>(null);
  const [editStaffForm, setEditStaffForm] = useState({
    name: "",
    email: "",
    password: "",
    role: "administrator",
    isActive: true,
    allowedMenus: [] as string[],
  });

  // Dialog Edit Paket & Kuota Klien (MAU & AI Response)
  const [isEditQuotaOpen, setIsEditQuotaOpen] = useState(false);
  const [quotaForm, setQuotaForm] = useState<{
    plan: string | null;
    maxMau: number;
    maxAiResponses: number;
    planPrice: number;
  }>({
    plan: null,
    maxMau: 0,
    maxAiResponses: 0,
    planPrice: 0,
  });

  const openEditQuotaModal = (client: any) => {
    const q = client.quota || {};
    const currentPlan = q.plan ? String(q.plan).toLowerCase() : null;
    const tier = currentPlan ? PLAN_TIERS.find((p) => p.key === currentPlan) : null;
    setQuotaForm({
      plan: currentPlan,
      maxMau: typeof q.maxMau === "number" ? q.maxMau : (tier ? tier.maxMau : 0),
      maxAiResponses:
        typeof q.maxAiResponses === "number" ? q.maxAiResponses : (tier ? tier.maxAiResponses : 0),
      planPrice: typeof q.planPrice === "number" ? q.planPrice : (tier ? tier.price : 0),
    });
    setIsEditQuotaOpen(true);
  };

  const handleSaveQuota = async () => {
    if (!selectedClient) return;
    try {
      const res = await fetch(`/api/v1/tenant/clients/${selectedClient.id}/quota`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(quotaForm),
      });
      if (res.ok) {
        toast.success("Paket dan kuota klien berhasil diperbarui!");
        setIsEditQuotaOpen(false);
        fetchClientDetail(selectedClient.id);
        fetchClients();
      } else {
        toast.error("Gagal memperbarui kuota klien");
      }
    } catch (e: any) {
      toast.error(e.message || "Gagal memperbarui kuota klien");
    }
  };

  // Dialog Top-Up & Booster Klien (Phase 4)
  const [isTopUpModalOpen, setIsTopUpModalOpen] = useState(false);
  const [topUpCatalog, setTopUpCatalog] = useState<any[]>(DEFAULT_TOPUP_CATALOG);
  const [selectedTopUpKey, setSelectedTopUpKey] = useState("BOOSTER_S");
  const [topUpCategoryFilter, setTopUpCategoryFilter] = useState<"all" | "booster" | "mau" | "ai" | "addon">("all");
  const [topUpNotes, setTopUpNotes] = useState("");
  const [applyingTopUp, setApplyingTopUp] = useState(false);

  const openTopUpModal = async () => {
    setIsTopUpModalOpen(true);
    try {
      const res = await fetch("/api/v1/tenant/topup/catalog");
      if (res.ok) {
        const json = await res.json();
        const list = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];
        if (list.length > 0) setTopUpCatalog(list);
      }
    } catch {}
  };

  const handleApplyTopUp = async () => {
    if (!selectedClient) return;
    setApplyingTopUp(true);
    try {
      const res = await fetch(`/api/v1/tenant/clients/${selectedClient.id}/topup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemKey: selectedTopUpKey, notes: topUpNotes }),
      });
      if (res.ok) {
        toast.success("Paket top-up / add-on berhasil ditambahkan ke akun klien!");
        setIsTopUpModalOpen(false);
        setTopUpNotes("");
        fetchClientDetail(selectedClient.id);
        fetchClients();
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.message || "Gagal menerapkan top-up");
      }
    } catch (e: any) {
      toast.error(e.message || "Gagal menerapkan top-up");
    } finally {
      setApplyingTopUp(false);
    }
  };

  const fetchClients = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/v1/tenant/clients/all");
      const data = await res.json();
      const list = Array.isArray(data) ? data : data.data || [];
      setClients(list);
    } catch (e) {
      console.error(e);
      toast.error("Gagal memuat daftar klien");
    } finally {
      setLoading(false);
    }
  };

  const fetchClientDetail = async (clientId: string) => {
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/v1/tenant/clients/${clientId}`);
      if (res.ok) {
        const data = await res.json();
        const clientData = data.data || data;
        setSelectedClient(clientData);
      } else {
        toast.error("Gagal memuat detail klien");
      }
    } catch (e) {
      console.error(e);
      toast.error("Gagal memuat detail klien");
    } finally {
      setDetailLoading(false);
    }
  };

  useEffect(() => {
    fetchClients();
  }, []);

  // Handler: Tambah Klien Baru
  const handleCreateClient = async () => {
    if (!addForm.companyName.trim() || !addForm.managerEmail.trim()) {
      toast.error("Nama perusahaan dan email manager wajib diisi.");
      return;
    }

    try {
      const res = await fetch("/api/v1/tenant/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(addForm),
      });

      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        setIsAddModalOpen(false);

        const expDate = data.trialExpiresAt
          ? new Date(data.trialExpiresAt).toLocaleDateString("id-ID", {
              day: "numeric",
              month: "long",
              year: "numeric",
            })
          : "14 Hari ke Depan";

        setCreatedTrialInfo({
          open: true,
          companyName: addForm.companyName,
          email: addForm.managerEmail,
          expiresAt: expDate,
          welcomeMessage:
            data.welcomeMessage ||
            `Halo ${addForm.managerName || "Bapak/Ibu"}, akun trial 14 hari ${addForm.companyName} Anda sudah aktif!\n\n🔗 Dashboard: https://app.zafii.tech\n📧 Login memakai akun ZAF Console Anda (email: ${addForm.managerEmail})\n⏳ Masa Berlaku: 14 Hari (s/d ${expDate})\n\nSilakan login ke dashboard untuk mencoba bot AI WhatsApp dan fitur CRM kami. Bila ada kendala, tim kami siap membantu!`,
        });

        setAddForm({
          companyName: "",
          category: "general",
          managerName: "",
          managerEmail: "",
          customFeatureNotes: "",
          enabledMenus: ["chatbot", "products", "knowledge", "crm", "followup", "overview", "settings"],
        });
        fetchClients();
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.message || "Gagal membuat klien baru.");
      }
    } catch (e: any) {
      toast.error(e.message || "Gagal membuat klien baru.");
    }
  };

  // Handler: Hapus Klien
  const handleDeleteClient = (clientId: string, clientName: string) => {
    setDeleteConfirmState({
      open: true,
      title: "Hapus Klien Perusahaan",
      description: `Apakah Anda yakin ingin menghapus klien "${clientName}"? Seluruh akun pengguna, data chatbot, dan histori akan dihapus permanen.`,
      onConfirm: async () => {
        try {
          const res = await fetch(`/api/v1/tenant/clients/${clientId}`, {
            method: "DELETE",
          });

          if (res.ok) {
            toast.success(`Klien "${clientName}" berhasil dihapus.`);
            setSelectedClient(null);
            fetchClients();
          } else {
            const err = await res.json().catch(() => ({}));
            toast.error(err.message || "Gagal menghapus klien.");
          }
        } catch (e: any) {
          toast.error(e.message || "Gagal menghapus klien.");
        }
      },
    });
  };

  // Handler: Buka Modal Edit Klien
  const openEditClientModal = (client: any) => {
    const meta = (client.metadata as any) || {};
    setEditClientForm({
      name: client.name || "",
      category: client.category || "general",
      phone: client.phone || "",
      address: client.address || "",
      agentName: client.agentName || "Asisten AI",
      agentTone: client.agentTone || "ramah dan profesional",
      systemPrompt: client.systemPrompt || "",
      wahaSessionName: meta.wahaSessionName || client.name?.toLowerCase().replace(/\s+/g, "-") || "",
    });
    setIsEditClientModalOpen(true);
  };

  // Handler: Simpan Edit Profil Klien
  const handleSaveClientDetail = async () => {
    if (!selectedClient) return;

    try {
      const res = await fetch(`/api/v1/tenant/clients/${selectedClient.id}/detail`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editClientForm.name,
          category: editClientForm.category,
          phone: editClientForm.phone,
          address: editClientForm.address,
          agentName: editClientForm.agentName,
          agentTone: editClientForm.agentTone,
          systemPrompt: editClientForm.systemPrompt,
          metadata: {
            wahaSessionName: editClientForm.wahaSessionName,
          },
        }),
      });

      if (res.ok) {
        toast.success("Informasi perusahaan berhasil diperbarui!");
        setIsEditClientModalOpen(false);
        fetchClientDetail(selectedClient.id);
        fetchClients();
      } else {
        toast.error("Gagal menyimpan perubahan.");
      }
    } catch (e: any) {
      toast.error(e.message || "Gagal menyimpan perubahan.");
    }
  };

  // Handler: Buka Modal Edit Menu Tenant
  const openEditMenusModal = (client: any) => {
    const meta = (client.metadata as any) || {};
    setEditMenus(meta.enabledMenus || ["chatbot", "products", "knowledge", "crm", "followup", "overview", "settings"]);
    setEditCategory(client.category || "general");
    setIsEditMenusModalOpen(true);
  };

  // Handler: Simpan Menu Tenant
  const handleSaveMenus = async () => {
    if (!selectedClient) return;

    try {
      const res = await fetch(`/api/v1/tenant/clients/${selectedClient.id}/menus`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabledMenus: editMenus,
          category: editCategory,
        }),
      });

      if (res.ok) {
        toast.success("Hak akses menu klien berhasil diperbarui!");
        setIsEditMenusModalOpen(false);
        fetchClientDetail(selectedClient.id);
        fetchClients();
      } else {
        toast.error("Gagal menyimpan menu.");
      }
    } catch (e: any) {
      toast.error(e.message || "Gagal menyimpan menu.");
    }
  };

  // Handler: Buka Modal Buat Akun Staf Baru
  const openAddStaffModal = () => {
    if (!selectedClient) return;
    const meta = (selectedClient.metadata as any) || {};
    const defaultMenus = meta.enabledMenus || ["chatbot", "products", "knowledge", "crm", "followup", "overview", "settings"];
    setStaffForm({
      name: "",
      email: "",
      password: "Password@123",
      role: "administrator",
      allowedMenus: [...defaultMenus],
    });
    setIsAddStaffOpen(true);
  };

  // Handler: Buat Akun Staf Baru
  const handleCreateStaff = async () => {
    if (!selectedClient || !staffForm.email.trim() || !staffForm.name.trim()) {
      toast.error("Nama dan email wajib diisi.");
      return;
    }

    try {
      const res = await fetch(`/api/v1/tenant/clients/${selectedClient.id}/users`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(staffForm),
      });

      if (res.ok) {
        toast.success(`Akun staf "${staffForm.name}" berhasil dibuat!`);
        setIsAddStaffOpen(false);
        fetchClientDetail(selectedClient.id);
        fetchClients();
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.message || "Gagal membuat akun staf.");
      }
    } catch (e: any) {
      toast.error(e.message || "Gagal membuat akun staf.");
    }
  };

  // Handler: Buka Modal Edit Staf
  const openEditStaffModal = (staff: any) => {
    setEditingStaff(staff);
    const meta = (selectedClient.metadata as any) || {};
    const defaultMenus = meta.enabledMenus || ["chatbot", "products", "knowledge", "crm", "followup", "overview", "settings"];
    setEditStaffForm({
      name: staff.name || "",
      email: staff.email || "",
      password: "", // Kosong jika tidak ubah password
      role: staff.role || "administrator",
      isActive: staff.isActive ?? true,
      allowedMenus: Array.isArray(staff.allowedMenus) ? [...staff.allowedMenus] : [...defaultMenus],
    });
    setIsEditStaffOpen(true);
  };

  // Handler: Simpan Edit Staf
  const handleUpdateStaff = async () => {
    if (!selectedClient || !editingStaff) return;

    try {
      const res = await fetch(`/api/v1/tenant/clients/${selectedClient.id}/users/${editingStaff.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editStaffForm),
      });

      if (res.ok) {
        toast.success("Akun staf berhasil diperbarui!");
        setIsEditStaffOpen(false);
        fetchClientDetail(selectedClient.id);
        fetchClients();
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.message || "Gagal memperbarui akun staf");
      }
    } catch (e: any) {
      toast.error(e.message || "Gagal memperbarui akun staf");
    }
  };

  // Handler: Hapus Akun Staf
  const handleDeleteStaff = (userId: string, userName: string) => {
    if (!selectedClient) return;
    setDeleteConfirmState({
      open: true,
      title: "Hapus Akun Pengguna",
      description: `Apakah Anda yakin ingin menghapus akun staf "${userName}" dari perusahaan ini?`,
      onConfirm: async () => {
        try {
          const res = await fetch(`/api/v1/tenant/clients/${selectedClient.id}/users/${userId}`, {
            method: "DELETE",
          });

          if (res.ok) {
            toast.success("Akun berhasil dihapus!");
            fetchClientDetail(selectedClient.id);
            fetchClients();
          } else {
            const err = await res.json().catch(() => ({}));
            toast.error(err.message || "Gagal menghapus akun");
          }
        } catch (e: any) {
          toast.error(e.message || "Gagal menghapus akun");
        }
      },
    });
  };

  // Handler: Buka Pratinjau Read-Only Akun Tenant (tanpa loginAsTenant / mutasi sesi auth)
  const handleOpenPreview = (client: any, user?: any) => {
    const fallbackUser =
      user ||
      client?.users?.find((u: any) => u.role === "manager") ||
      client?.users?.[0] ||
      null;
    setPreviewTarget({ client, user: fallbackUser });
  };

  const filteredClients = clients.filter((c) => {
    const query = search.toLowerCase();
    const nameMatch = c.name?.toLowerCase().includes(query);
    const catMatch = c.category?.toLowerCase().includes(query);
    const managerMatch = c.users?.some((u: any) => u.email?.toLowerCase().includes(query) || u.name?.toLowerCase().includes(query));
    return nameMatch || catMatch || managerMatch;
  });

  // =========================================================================
  // VIEW 2: HALAMAN DETAIL KLIEN
  // =========================================================================
  if (selectedClient) {
    const meta = (selectedClient.metadata as any) || {};
    const enabledList = meta.enabledMenus || ["chatbot", "products", "knowledge", "crm", "followup", "overview", "settings"];
    const usersList = selectedClient.users || [];

    // Filter modul yang memang aktif pada tenant ini
    const tenantActiveModules = AVAILABLE_MODULES.filter((m) => enabledList.includes(m.key));

    return (
      <div className="space-y-6 animate-in fade-in duration-200">
        {/* Tombol Navigasi Kembali */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSelectedClient(null)}
            className="text-sm gap-2 -ml-2 text-muted-foreground hover:text-foreground font-medium"
          >
            <ArrowLeft className="h-4 w-4" /> Kembali ke Daftar Klien
          </Button>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              className="border-emerald-600/40 text-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-xs gap-1.5 shadow-sm font-semibold"
              onClick={() => {
                const manager = usersList.find((u: any) => u.role === "manager") || usersList[0];
                handleOpenPreview(selectedClient, manager);
              }}
            >
              <Eye className="h-3.5 w-3.5" /> Pratinjau Read-Only
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="text-xs gap-1.5"
              onClick={() => openEditClientModal(selectedClient)}
            >
              <Edit2 className="h-3.5 w-3.5" /> Edit Perusahaan
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="text-xs gap-1.5"
              onClick={() => openEditMenusModal(selectedClient)}
            >
              <Shield className="h-3.5 w-3.5 text-indigo-600" /> Hak Akses Menu
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-xs text-rose-600 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40"
              onClick={() => handleDeleteClient(selectedClient.id, selectedClient.name)}
            >
              <Trash2 className="h-3.5 w-3.5 mr-1" /> Hapus Klien
            </Button>
          </div>
        </div>

        {/* Header Klien Card */}
        <Card className="p-6 bg-gradient-to-r from-background via-muted/20 to-background border shadow-sm">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="h-16 w-16 rounded-2xl bg-emerald-600 text-white flex items-center justify-center font-bold text-2xl shadow-sm ring-4 ring-emerald-100 dark:ring-emerald-950">
                {selectedClient.name.charAt(0).toUpperCase()}
              </div>
              <div>
                <div className="flex items-center gap-2.5">
                  <h1 className="text-2xl font-bold tracking-tight text-foreground">{selectedClient.name}</h1>
                  <Badge variant="secondary" className="capitalize text-xs font-semibold px-2.5 py-0.5">
                    {selectedClient.category || "General"}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground font-mono mt-1">
                  ID: {selectedClient.id}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 text-xs">
              <div className="px-3 py-2 rounded-2xl bg-background border shadow-2xs text-center min-w-[70px]">
                <span className="text-muted-foreground block text-[10px] font-medium">Staf (User)</span>
                <strong className="text-sm font-bold text-foreground">
                  {usersList.length} / {selectedClient.quota?.maxUsers ?? 1}
                  {(selectedClient.quota?.extraUsers || 0) > 0 && (
                    <span className="text-[10px] text-amber-600 font-semibold ml-0.5" title={`Add-on +${selectedClient.quota.extraUsers} staf`}>
                      (+{selectedClient.quota.extraUsers})
                    </span>
                  )}
                </strong>
              </div>
              <div className="px-3 py-2 rounded-2xl bg-background border shadow-2xs text-center min-w-[70px]">
                <span className="text-muted-foreground block text-[10px] font-medium">Nomor WA</span>
                <strong className="text-sm font-bold text-foreground">
                  {selectedClient.whatsappInstances?.length || 0} / {selectedClient.quota?.maxWhatsapp ?? 1}
                  {(selectedClient.quota?.extraWhatsapp || 0) > 0 && (
                    <span className="text-[10px] text-amber-600 font-semibold ml-0.5" title={`Add-on +${selectedClient.quota.extraWhatsapp} nomor WA`}>
                      (+{selectedClient.quota.extraWhatsapp})
                    </span>
                  )}
                </strong>
              </div>
              <div className="px-3 py-2 rounded-2xl bg-background border shadow-2xs text-center min-w-[70px]">
                <span className="text-muted-foreground block text-[10px] font-medium">Proyek</span>
                <strong className="text-sm font-bold text-foreground">
                  {selectedClient.quota?.projectsUsed ?? (selectedClient._count?.resourceGroups || 0)} / {selectedClient.quota?.maxProjects ?? 1}
                  {(selectedClient.quota?.extraProjects || 0) > 0 && (
                    <span className="text-[10px] text-amber-600 font-semibold ml-0.5" title={`Add-on +${selectedClient.quota.extraProjects} proyek`}>
                      (+{selectedClient.quota.extraProjects})
                    </span>
                  )}
                </strong>
              </div>
              <div className="px-3 py-2 rounded-2xl bg-background border shadow-2xs text-center min-w-[70px]">
                <span className="text-muted-foreground block text-[10px] font-medium">Paket</span>
                <strong className={`text-sm font-bold ${selectedClient.quota?.plan ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"}`}>
                  {selectedClient.quota?.plan ? (selectedClient.quota?.planName || selectedClient.quota?.plan) : "Tanpa Paket"}
                </strong>
              </div>
              <div className="px-3 py-2 rounded-2xl bg-background border shadow-2xs text-center min-w-[85px]">
                <span className="text-muted-foreground block text-[10px] font-medium">Kontak (MAU)</span>
                <strong className="text-sm font-mono font-bold text-foreground">
                  {(selectedClient.quota?.mauUsed || 0).toLocaleString()} / {(selectedClient.quota?.maxMau || 0).toLocaleString()}
                </strong>
              </div>
              <div className="px-3 py-2 rounded-2xl bg-background border shadow-2xs text-center min-w-[85px]">
                <span className="text-muted-foreground block text-[10px] font-medium">Respons AI</span>
                <strong className="text-sm font-mono font-bold text-foreground">
                  {(selectedClient.quota?.aiResponsesUsed || 0).toLocaleString()} / {(selectedClient.quota?.maxAiResponses || 0).toLocaleString()}
                </strong>
              </div>
              <div className="px-3 py-2 rounded-2xl bg-background border shadow-2xs text-center min-w-[95px]">
                <span className="text-muted-foreground block text-[10px] font-medium">Token Digunakan</span>
                <strong className="text-sm font-mono font-bold text-emerald-600 dark:text-emerald-400">
                  {(selectedClient.quota?.tokensUsed || 0).toLocaleString()}
                </strong>
                <span className="block text-[9px] text-muted-foreground font-mono">
                  ~Rp {(selectedClient.quota?.estimatedCostIdr || 0).toLocaleString()}
                </span>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="h-10 px-3 text-xs gap-1.5 border-emerald-600/40 text-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 font-medium shrink-0"
                onClick={() => openEditQuotaModal(selectedClient)}
              >
                <SlidersHorizontal className="h-3.5 w-3.5 text-emerald-600" />
                Atur Kuota
              </Button>
            </div>
          </div>
        </Card>

        {/* Professional, Spacious Navigation Tabs (Fixes Image 1) */}
        <Tabs defaultValue="staff" className="space-y-6">
          <div className="flex items-center border-b pb-3">
            <TabsList className="h-12 p-1.5 bg-muted/60 dark:bg-muted/30 rounded-2xl border flex items-center gap-1.5 w-full sm:w-auto shadow-xs">
              <TabsTrigger
                value="staff"
                className="h-9 px-5 rounded-xl text-sm font-semibold transition-all data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs flex items-center gap-2.5 text-muted-foreground hover:text-foreground"
              >
                <Users className="h-4 w-4" />
                <span>Manajemen Akun &amp; Staf</span>
                <span className="ml-1 px-2 py-0.5 rounded-full text-xs font-bold bg-muted dark:bg-muted/60 text-foreground border border-border">
                  {usersList.length}
                </span>
              </TabsTrigger>

              <TabsTrigger
                value="profile"
                className="h-9 px-5 rounded-xl text-sm font-semibold transition-all data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs flex items-center gap-2.5 text-muted-foreground hover:text-foreground"
              >
                <Building2 className="h-4 w-4" />
                <span>Profil &amp; Konfigurasi Bot</span>
              </TabsTrigger>

              <TabsTrigger
                value="menus"
                className="h-9 px-5 rounded-xl text-sm font-semibold transition-all data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs flex items-center gap-2.5 text-muted-foreground hover:text-foreground"
              >
                <Shield className="h-4 w-4" />
                <span>Hak Akses Fitur Klien</span>
                <span className="ml-1 px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800">
                  {tenantActiveModules.length}
                </span>
              </TabsTrigger>

              <TabsTrigger
                value="quota"
                className="h-9 px-5 rounded-xl text-sm font-semibold transition-all data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs flex items-center gap-2.5 text-muted-foreground hover:text-foreground"
              >
                <Sparkles className="h-4 w-4 text-emerald-600" />
                <span>Paket &amp; Kuota (MAU/AI)</span>
              </TabsTrigger>
            </TabsList>
          </div>

          {/* TAB 1: MANAJEMEN AKUN & STAF (DENGAN CUSTOM AKSES MENU PER AKUN) */}
          <TabsContent value="staff" className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-foreground">Daftar Akun Pengguna &amp; Hak Akses</h3>
                <p className="text-xs text-muted-foreground">
                  Kelola kredensial dan atur secara spesifik menu mana saja yang boleh dibuka oleh masing-masing akun.
                </p>
              </div>
              <Button
                size="sm"
                className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs gap-1.5 shadow-sm font-semibold h-9 px-4"
                onClick={openAddStaffModal}
              >
                <UserPlus className="h-4 w-4" /> Tambah Akun Pengguna
              </Button>
            </div>

            <Card className="overflow-hidden border shadow-xs">
              {usersList.length === 0 ? (
                <div className="py-16 text-center text-xs text-muted-foreground">
                  Belum ada akun staf untuk perusahaan ini. Klik tombol di atas untuk membuatkan akun.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-muted/50 border-b text-muted-foreground font-medium">
                      <tr>
                        <th className="p-3.5">Nama Pengguna</th>
                        <th className="p-3.5">Email Login</th>
                        <th className="p-3.5">Peran / Role</th>
                        <th className="p-3.5">Sumber Akun</th>
                        <th className="p-3.5">Hak Akses Menu Akun</th>
                        <th className="p-3.5">Status</th>
                        <th className="p-3.5">Dibuat</th>
                        <th className="p-3.5 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {usersList.map((u: any) => {
                        const userAllowed = Array.isArray(u.allowedMenus) ? u.allowedMenus : enabledList;
                        const hasFullAccess = enabledList.every((k: string) => userAllowed.includes(k));

                        return (
                          <tr key={u.id} className="hover:bg-muted/30 transition-colors">
                            <td className="p-3.5">
                              <div className="flex items-center gap-2.5">
                                <div className="h-8 w-8 rounded-lg bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 font-bold flex items-center justify-center text-xs">
                                  {u.name?.charAt(0).toUpperCase()}
                                </div>
                                <span className="font-semibold text-foreground text-sm">{u.name}</span>
                              </div>
                            </td>
                            <td className="p-3.5 font-mono text-muted-foreground">{u.email}</td>
                            <td className="p-3.5">
                              <Badge
                                variant="outline"
                                className="border-slate-300 bg-slate-50 text-slate-700 dark:bg-slate-800 dark:text-slate-300 uppercase text-[10px]"
                              >
                                {u.role}
                              </Badge>
                            </td>
                            <td className="p-3.5">
                              <AccountSourceBadge authSource={u.authSource} />
                            </td>
                            <td className="p-3.5">
                              <div className="flex flex-wrap gap-1 max-w-xs">
                                {hasFullAccess ? (
                                  <Badge variant="secondary" className="text-[10px] bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 inline-flex items-center gap-1">
                                    <Check className="h-3 w-3 text-emerald-600" /> Semua Menu Klien ({userAllowed.length})
                                  </Badge>
                                ) : (
                                  userAllowed.map((mKey: string) => {
                                    const mod = AVAILABLE_MODULES.find((m) => m.key === mKey);
                                    return (
                                      <Badge key={mKey} variant="outline" className="text-[10px] py-0 px-1.5 bg-background">
                                        {mod?.label || mKey}
                                      </Badge>
                                    );
                                  })
                                )}
                              </div>
                            </td>
                            <td className="p-3.5">
                              <span className="inline-flex items-center gap-1.5 font-medium">
                                <span className={`h-2 w-2 rounded-full ${u.isActive !== false ? "bg-emerald-500" : "bg-rose-500"}`} />
                                {u.isActive !== false ? "Aktif" : "Nonaktif"}
                              </span>
                            </td>
                            <td className="p-3.5 text-muted-foreground">
                              {new Date(u.createdAt).toLocaleDateString("id-ID", {
                                day: "numeric",
                                month: "short",
                                year: "numeric",
                              })}
                            </td>
                            <td className="p-3.5 text-right space-x-1 whitespace-nowrap">
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-8 text-xs text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                                onClick={() => handleOpenPreview(selectedClient, u)}
                                title="Pratinjau hak akses & tampilan akun ini (read-only)"
                              >
                                <Eye className="h-3.5 w-3.5 mr-1" /> Pratinjau
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-muted-foreground hover:text-foreground"
                                onClick={() => openEditStaffModal(u)}
                                title="Edit Akun & Hak Menu"
                              >
                                <Edit2 className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-rose-600 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                                onClick={() => handleDeleteStaff(u.id, u.name)}
                                title="Hapus Akun"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </TabsContent>

          {/* TAB 2: PROFIL & KONFIGURASI BOT */}
          <TabsContent value="profile" className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <Card className="p-5 space-y-3">
                <h4 className="font-bold text-sm text-foreground flex items-center gap-2">
                  <Building2 className="h-4 w-4 text-emerald-600" /> Informasi Perusahaan
                </h4>
                <div className="space-y-2.5 pt-2 border-t text-muted-foreground">
                  <div>
                    <span className="text-[11px] font-medium text-foreground block">Alamat / Lokasi:</span>
                    <span>{selectedClient.address || "Belum diatur"}</span>
                  </div>
                  <div>
                    <span className="text-[11px] font-medium text-foreground block">Nomor WhatsApp Bisnis:</span>
                    <span className="font-mono">{selectedClient.phone || "Belum diatur"}</span>
                  </div>
                  <div>
                    <span className="text-[11px] font-medium text-foreground block">Kategori Bisnis:</span>
                    <span className="capitalize font-semibold text-foreground">{selectedClient.category || "General"}</span>
                  </div>
                </div>
              </Card>

              <Card className="p-5 space-y-3">
                <h4 className="font-bold text-sm text-foreground flex items-center gap-2">
                  <Bot className="h-4 w-4 text-blue-600" /> Identitas Asisten AI
                </h4>
                <div className="space-y-2.5 pt-2 border-t text-muted-foreground">
                  <div>
                    <span className="text-[11px] font-medium text-foreground block">Nama Agen Bot:</span>
                    <span className="font-semibold text-foreground">{selectedClient.agentName || "Asisten AI"}</span>
                  </div>
                  <div>
                    <span className="text-[11px] font-medium text-foreground block">Tone &amp; Karakter:</span>
                    <span>{selectedClient.agentTone || "Ramah & Profesional"}</span>
                  </div>
                  <div>
                    <span className="text-[11px] font-medium text-foreground block">Sesi WhatsApp Terhubung:</span>
                    <span className="font-mono text-emerald-600 font-semibold">{meta.wahaSessionName || "-"}</span>
                  </div>
                </div>
              </Card>
            </div>

            {selectedClient.systemPrompt && (
              <Card className="p-5 space-y-2 text-xs">
                <span className="font-semibold text-foreground">System Prompt Khusus:</span>
                <p className="p-3 bg-muted/40 rounded-lg whitespace-pre-wrap leading-relaxed text-muted-foreground font-mono text-[11px]">
                  {selectedClient.systemPrompt}
                </p>
              </Card>
            )}
          </TabsContent>

          {/* TAB 3: HAK AKSES FITUR KLIEN */}
          <TabsContent value="menus" className="space-y-4">
            <Card className="p-5">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h4 className="font-bold text-sm">Modul Fitur yang Diaktifkan untuk Klien Ini</h4>
                  <p className="text-xs text-muted-foreground">
                    Modul ini menentukan menu apa saja yang tersedia untuk perusahaan {selectedClient.name}.
                  </p>
                </div>
                <Button size="sm" variant="outline" className="text-xs" onClick={() => openEditMenusModal(selectedClient)}>
                  Ubah Hak Akses Klien
                </Button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                {AVAILABLE_MODULES.map((m) => {
                  const isEnabled = enabledList.includes(m.key);
                  const Icon = m.icon;
                  return (
                    <div
                      key={m.key}
                      className={`p-3.5 rounded-xl border flex items-start gap-3 transition-colors ${
                        isEnabled
                          ? "border-emerald-300 bg-emerald-50/50 dark:bg-emerald-950/20"
                          : "border-border bg-muted/30 opacity-60"
                      }`}
                    >
                      <div className={`p-2 rounded-lg ${isEnabled ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50" : "bg-muted text-muted-foreground"}`}>
                        <Icon className="h-4 w-4" />
                      </div>
                      <div>
                        <p className="font-semibold text-xs text-foreground">{m.label}</p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">{m.desc}</p>
                        <Badge variant={isEnabled ? "default" : "secondary"} className="mt-2 text-[9px] h-4">
                          {isEnabled ? "Aktif" : "Nonaktif"}
                        </Badge>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>
          </TabsContent>

          {/* TAB 4: PAKET & KUOTA CHATBOT (MAU & AI RESPONSE) */}
          <TabsContent value="quota" className="space-y-4">
            <Card className="p-5 border shadow-xs space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h4 className="font-bold text-base">Status Paket &amp; Penggunaan Kuota</h4>
                    <Badge className="bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950 dark:text-emerald-300">
                      {selectedClient.quota?.planName || "Free Trial"}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Skema kuota dihitung dari jumlah kontak unik (1 nomor = 1 MAU) dan bubble chat balasan otomatis bot AI.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30 text-xs gap-1.5 font-semibold"
                    onClick={openTopUpModal}
                  >
                    <Zap className="h-3.5 w-3.5 text-amber-500" /> Beli Top-Up / Booster
                  </Button>
                  <Button
                    size="sm"
                    className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs gap-1.5 font-semibold"
                    onClick={() => openEditQuotaModal(selectedClient)}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" /> Ubah Paket / Kuota
                  </Button>
                </div>
              </div>

              {/* Extra Quota Banner if Top-Up / Add-On Active */}
              {(
                (selectedClient.quota?.extraMau || 0) > 0 ||
                (selectedClient.quota?.extraAiResponses || 0) > 0 ||
                (selectedClient.quota?.extraUsers || 0) > 0 ||
                (selectedClient.quota?.extraWhatsapp || 0) > 0 ||
                (selectedClient.quota?.extraProjects || 0) > 0
              ) && (
                <div className="p-3.5 rounded-xl border border-amber-300/60 bg-amber-50/60 dark:bg-amber-950/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div className="flex items-start sm:items-center gap-2 text-amber-900 dark:text-amber-200">
                    <Sparkles className="h-4 w-4 text-amber-600 shrink-0 mt-0.5 sm:mt-0" />
                    <div>
                      <strong>Saldo Kuota Tambahan &amp; Add-On Aktif:</strong>{" "}
                      <span className="opacity-95 font-medium">
                        {[
                          (selectedClient.quota?.extraMau || 0) > 0 && `+${selectedClient.quota.extraMau.toLocaleString()} MAU`,
                          (selectedClient.quota?.extraAiResponses || 0) > 0 && `+${selectedClient.quota.extraAiResponses.toLocaleString()} Respons AI`,
                          (selectedClient.quota?.extraUsers || 0) > 0 && `+${selectedClient.quota.extraUsers} User Staf`,
                          (selectedClient.quota?.extraWhatsapp || 0) > 0 && `+${selectedClient.quota.extraWhatsapp} Nomor WA`,
                          (selectedClient.quota?.extraProjects || 0) > 0 && `+${selectedClient.quota.extraProjects} Proyek`,
                        ].filter(Boolean).join(" • ")}
                      </span>
                    </div>
                  </div>
                  <Badge className="bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-300 text-[10px] shrink-0 self-start sm:self-auto">
                    Add-On / Booster Aktif
                  </Badge>
                </div>
              )}

              {/* Progress Meters: Kuota Utama */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl border bg-muted/20 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold flex items-center gap-1.5">
                      <Users className="h-4 w-4 text-blue-600" /> Kontak Unik (MAU)
                    </span>
                    <span className="font-mono font-bold text-sm">
                      {(selectedClient.quota?.mauUsed || 0).toLocaleString()} / {(selectedClient.quota?.maxMau || 0).toLocaleString()}
                      {(selectedClient.quota?.extraMau || 0) > 0 && (
                        <span className="text-[10px] text-amber-600 font-normal ml-1">
                          (+{selectedClient.quota.extraMau.toLocaleString()})
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="h-3 w-full bg-muted rounded-full overflow-hidden">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all duration-500",
                        selectedClient.quota?.isMauExceeded
                          ? "bg-rose-600"
                          : (selectedClient.quota?.mauPercent || 0) >= 80
                            ? "bg-amber-500"
                            : "bg-blue-600"
                      )}
                      style={{ width: `${selectedClient.quota?.mauPercent || 0}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-1">
                    <span>1 nomor WhatsApp yang chat = 1 MAU</span>
                    <span className="font-bold">{selectedClient.quota?.mauPercent || 0}% terpakai</span>
                  </div>
                </div>

                <div className="p-4 rounded-xl border bg-muted/20 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold flex items-center gap-1.5">
                      <Bot className="h-4 w-4 text-emerald-600" /> Respons AI (Bubble Chat)
                    </span>
                    <span className="font-mono font-bold text-sm">
                      {(selectedClient.quota?.aiResponsesUsed || 0).toLocaleString()} / {(selectedClient.quota?.maxAiResponses || 0).toLocaleString()}
                      {(selectedClient.quota?.extraAiResponses || 0) > 0 && (
                        <span className="text-[10px] text-amber-600 font-normal ml-1">
                          (+{selectedClient.quota.extraAiResponses.toLocaleString()})
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="h-3 w-full bg-muted rounded-full overflow-hidden">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all duration-500",
                        selectedClient.quota?.isAiResponsesExceeded
                          ? "bg-rose-600"
                          : (selectedClient.quota?.aiResponsesPercent || 0) >= 80
                            ? "bg-amber-500"
                            : "bg-emerald-600"
                      )}
                      style={{ width: `${selectedClient.quota?.aiResponsesPercent || 0}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-1">
                    <span>1 bubble balasan bot = 1 AI response</span>
                    <span className="font-bold">{selectedClient.quota?.aiResponsesPercent || 0}% terpakai</span>
                  </div>
                </div>
              </div>

              {/* Kapasitas Entitas & Add-On Slots */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3.5 rounded-xl border bg-background flex items-center justify-between text-xs">
                  <div className="space-y-0.5">
                    <span className="text-muted-foreground flex items-center gap-1 font-medium">
                      <Users className="h-3.5 w-3.5 text-blue-600" /> Slot User / Staf
                    </span>
                    <p className="text-xs text-muted-foreground">
                      {(selectedClient.quota?.extraUsers || 0) > 0 ? `Termasuk +${selectedClient.quota.extraUsers} add-on` : "Sesuai kuota paket"}
                    </p>
                  </div>
                  <div className="text-right">
                    <span className="font-mono font-bold text-base text-foreground">
                      {usersList.length} / {selectedClient.quota?.maxUsers ?? 1}
                    </span>
                    {(selectedClient.quota?.extraUsers || 0) > 0 && (
                      <span className="block text-[10px] text-amber-600 font-semibold">(+{selectedClient.quota.extraUsers} Add-on)</span>
                    )}
                  </div>
                </div>

                <div className="p-3.5 rounded-xl border bg-background flex items-center justify-between text-xs">
                  <div className="space-y-0.5">
                    <span className="text-muted-foreground flex items-center gap-1 font-medium">
                      <Phone className="h-3.5 w-3.5 text-indigo-600" /> Nomor WhatsApp
                    </span>
                    <p className="text-xs text-muted-foreground">
                      {(selectedClient.quota?.extraWhatsapp || 0) > 0 ? `Termasuk +${selectedClient.quota.extraWhatsapp} add-on` : "Sesuai kuota paket"}
                    </p>
                  </div>
                  <div className="text-right">
                    <span className="font-mono font-bold text-base text-foreground">
                      {selectedClient.whatsappInstances?.length || 0} / {selectedClient.quota?.maxWhatsapp ?? 1}
                    </span>
                    {(selectedClient.quota?.extraWhatsapp || 0) > 0 && (
                      <span className="block text-[10px] text-amber-600 font-semibold">(+{selectedClient.quota.extraWhatsapp} Add-on)</span>
                    )}
                  </div>
                </div>

                <div className="p-3.5 rounded-xl border bg-background flex items-center justify-between text-xs">
                  <div className="space-y-0.5">
                    <span className="text-muted-foreground flex items-center gap-1 font-medium">
                      <Building2 className="h-3.5 w-3.5 text-amber-600" /> Proyek Siteplan
                    </span>
                    <p className="text-xs text-muted-foreground">
                      {(selectedClient.quota?.extraProjects || 0) > 0 ? `Termasuk +${selectedClient.quota.extraProjects} add-on` : "Sesuai kuota paket"}
                    </p>
                  </div>
                  <div className="text-right">
                    <span className="font-mono font-bold text-base text-foreground">
                      {selectedClient.quota?.projectsUsed ?? (selectedClient._count?.resourceGroups || 0)} / {selectedClient.quota?.maxProjects ?? 1}
                    </span>
                    {(selectedClient.quota?.extraProjects || 0) > 0 && (
                      <span className="block text-[10px] text-amber-600 font-semibold">(+{selectedClient.quota.extraProjects} Add-on)</span>
                    )}
                  </div>
                </div>
              </div>

              {/* Tier Cards Comparison */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h5 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                    Pilihan Paket Standar Platform (4 Tier Resmi)
                  </h5>
                  {!selectedClient.quota?.plan && (
                    <Badge variant="outline" className="text-[10px] text-amber-700 bg-amber-50 border-amber-300 dark:bg-amber-950/50 dark:text-amber-300 font-semibold">
                      Akun ini belum memiliki paket aktif
                    </Badge>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {PLAN_TIERS.filter(p => p.key !== "custom").map((p) => {
                    const isCurrent = (selectedClient.quota?.plan || null) === p.key;
                    return (
                      <div
                        key={p.key}
                        className={cn(
                          "p-4 rounded-xl border flex flex-col justify-between transition-all",
                          isCurrent
                            ? "border-emerald-600 bg-emerald-50/40 dark:bg-emerald-950/20 ring-2 ring-emerald-500/20 shadow-xs"
                            : "bg-background hover:bg-muted/30"
                        )}
                      >
                        <div>
                          <div className="flex items-center justify-between">
                            <h6 className="font-bold text-sm">{p.name}</h6>
                            {isCurrent && (
                              <Badge className="bg-emerald-600 text-white text-[9px] h-4">Aktif</Badge>
                            )}
                          </div>
                          <p className="font-bold text-base text-emerald-700 dark:text-emerald-300 mt-1">{p.priceLabel}</p>
                          <div className="text-xs text-muted-foreground space-y-1.5 mt-3">
                            <p className="flex items-center gap-1.5 font-medium text-foreground">
                              <Users className="h-3.5 w-3.5 text-blue-600 shrink-0" />
                              {p.maxMau.toLocaleString()} MAU
                            </p>
                            <p className="flex items-center gap-1.5 font-medium text-foreground">
                              <Bot className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                              {p.maxAiResponses.toLocaleString()} Respons AI
                            </p>
                            <p className="flex items-center gap-1.5 text-[11px]">
                              <Phone className="h-3 w-3 text-indigo-500 shrink-0" />
                              {p.whatsappNumbers} Nomor WhatsApp
                            </p>
                            <p className="flex items-center gap-1.5 text-[11px]">
                              <Building2 className="h-3 w-3 text-amber-500 shrink-0" />
                              {p.maxProjects} Proyek (Siteplan)
                            </p>
                            <p className="flex items-center gap-1.5 text-[11px]">
                              <ShieldCheck className="h-3 w-3 text-teal-500 shrink-0" />
                              {p.support}
                            </p>
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant={isCurrent ? "outline" : "default"}
                          className={cn("w-full mt-4 text-xs h-8 font-semibold", isCurrent ? "border-emerald-600 text-emerald-700" : "bg-emerald-600 hover:bg-emerald-700 text-white")}
                          onClick={() => {
                            setQuotaForm({
                              plan: p.key,
                              maxMau: p.maxMau,
                              maxAiResponses: p.maxAiResponses,
                              planPrice: p.price,
                            });
                            setIsEditQuotaOpen(true);
                          }}
                        >
                          {isCurrent ? "Edit Kuota" : "Pilih Paket Ini"}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Riwayat Pembelian Top-Up / Booster */}
              {Array.isArray(selectedClient.quota?.topups) && selectedClient.quota.topups.length > 0 && (
                <div className="pt-4 border-t space-y-3">
                  <h5 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                    Riwayat Pembelian Top-Up &amp; Booster ({selectedClient.quota.topups.length})
                  </h5>
                  <div className="space-y-2">
                    {selectedClient.quota.topups.map((t: any) => (
                      <div key={t.id} className="p-3 rounded-xl border bg-muted/20 flex items-center justify-between text-xs">
                        <div>
                          <p className="font-bold text-foreground">
                            {t.name} <span className="text-[10px] text-muted-foreground font-mono">({t.itemKey})</span>
                          </p>
                          <p className="text-[11px] text-muted-foreground mt-0.5">
                            {t.mau > 0 ? `+${t.mau.toLocaleString()} MAU ` : ""}
                            {t.ai > 0 ? `+${t.ai.toLocaleString()} Respons AI ` : ""}
                            {t.whatsapp > 0 ? `+${t.whatsapp} Nomor WA ` : ""}
                            {t.users > 0 ? `+${t.users} User ` : ""}
                            {t.projects > 0 ? `+${t.projects} Proyek ` : ""}
                            {t.notes ? `• ${t.notes}` : ""}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-bold text-emerald-600 font-mono">
                            Rp {Number(t.price || 0).toLocaleString("id-ID")}
                          </p>
                          <p className="text-[10px] text-muted-foreground">
                            {new Date(t.createdAt).toLocaleDateString("id-ID")}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </Card>
          </TabsContent>
        </Tabs>

        {/* DIALOG: EDIT PAKET & KUOTA KLIEN (MAU & AI RESPONSE) */}
        <Dialog open={isEditQuotaOpen} onOpenChange={setIsEditQuotaOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Sparkles className="h-5 w-5 text-emerald-600" />
                Atur Paket &amp; Kuota Klien
              </DialogTitle>
              <DialogDescription>
                Atur paket langganan dan batasan kuota MAU serta bubble respons AI untuk <strong>{selectedClient.name}</strong>.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-2 text-xs">
              <div className="space-y-1.5">
                <Label className="font-semibold">Pilih Skema Paket</Label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {/* Opsi 1: Tanpa Paket (Null) */}
                  <button
                    type="button"
                    onClick={() => {
                      setQuotaForm({
                        plan: null,
                        maxMau: 0,
                        maxAiResponses: 0,
                        planPrice: 0,
                      });
                    }}
                    className={cn(
                      "p-2.5 rounded-xl border text-left transition-all",
                      quotaForm.plan === null
                        ? "border-amber-600 bg-amber-50 dark:bg-amber-950/40 ring-1 ring-amber-600"
                        : "hover:bg-muted/50 border-border"
                    )}
                  >
                    <p className="font-bold text-xs text-amber-900 dark:text-amber-200">Tanpa Paket</p>
                    <p className="text-[10px] text-muted-foreground font-semibold">Null</p>
                    <p className="text-[9px] text-muted-foreground mt-0.5">Atur mandiri nanti</p>
                  </button>

                  {/* 4 Tier Resmi & Kustom */}
                  {PLAN_TIERS.map((tier) => {
                    const isSelected = quotaForm.plan === tier.key;
                    return (
                      <button
                        key={tier.key}
                        type="button"
                        onClick={() => {
                          setQuotaForm({
                            plan: tier.key,
                            maxMau: tier.maxMau,
                            maxAiResponses: tier.maxAiResponses,
                            planPrice: tier.price,
                          });
                        }}
                        className={cn(
                          "p-2.5 rounded-xl border text-left transition-all",
                          isSelected
                            ? "border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 ring-1 ring-emerald-600"
                            : "hover:bg-muted/50 border-border"
                        )}
                      >
                        <p className="font-bold text-xs">{tier.name}</p>
                        <p className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold">{tier.priceLabel}</p>
                        <p className="text-[9px] text-muted-foreground mt-0.5">{tier.maxMau.toLocaleString()} MAU</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-2 border-t">
                <div className="space-y-1">
                  <Label className="font-semibold flex items-center gap-1">
                    <Users className="h-3.5 w-3.5 text-blue-600" /> Batas MAU (Nomor)
                  </Label>
                  <Input
                    type="number"
                    value={quotaForm.maxMau}
                    onChange={(e) => setQuotaForm({ ...quotaForm, maxMau: Number(e.target.value) || 0 })}
                    className="h-8 font-mono"
                  />
                  <p className="text-[10px] text-muted-foreground">1 nomor unik = 1 MAU</p>
                </div>

                <div className="space-y-1">
                  <Label className="font-semibold flex items-center gap-1">
                    <Bot className="h-3.5 w-3.5 text-emerald-600" /> Batas Respons AI
                  </Label>
                  <Input
                    type="number"
                    value={quotaForm.maxAiResponses}
                    onChange={(e) => setQuotaForm({ ...quotaForm, maxAiResponses: Number(e.target.value) || 0 })}
                    className="h-8 font-mono"
                  />
                  <p className="text-[10px] text-muted-foreground">1 bubble bot = 1 respons</p>
                </div>
              </div>

              <div className="space-y-1">
                <Label className="font-semibold">Harga Langganan (Rp / bulan)</Label>
                <Input
                  type="number"
                  value={quotaForm.planPrice}
                  onChange={(e) => setQuotaForm({ ...quotaForm, planPrice: Number(e.target.value) || 0 })}
                  className="h-8 font-mono"
                  placeholder="0"
                />
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => setIsEditQuotaOpen(false)}>
                Batal
              </Button>
              <Button size="sm" onClick={handleSaveQuota} className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold">
                Simpan Paket &amp; Kuota
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* DIALOG: TOP-UP & BOOSTER KLIEN (PHASE 4) */}
        <Dialog open={isTopUpModalOpen} onOpenChange={setIsTopUpModalOpen}>
          <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Zap className="h-5 w-5 text-amber-500" />
                Beli Top-Up Kuota / Booster: {selectedClient.name}
              </DialogTitle>
              <DialogDescription className="text-xs">
                Pilih paket kuota tambahan atau add-on untuk akun klien ini. Kuota AI tidak pernah hangus.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-2 text-xs">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label className="font-semibold">Pilih Paket Top-Up / Booster</Label>
                  <span className="text-[10px] text-muted-foreground">
                    {topUpCatalog.length} pilihan paket
                  </span>
                </div>

                <div className="flex items-center gap-1 overflow-x-auto pb-1">
                  {[
                    { key: "all", label: "Semua" },
                    { key: "booster", label: "Booster" },
                    { key: "mau", label: "MAU" },
                    { key: "ai", label: "Respons AI" },
                    { key: "addon", label: "Add-On" },
                  ].map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => setTopUpCategoryFilter(f.key as any)}
                      className={cn(
                        "px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all shrink-0",
                        topUpCategoryFilter === f.key
                          ? "bg-amber-600 text-white shadow-xs"
                          : "bg-muted/50 text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[300px] overflow-y-auto pr-1">
                  {topUpCatalog
                    .filter(
                      (item) =>
                        topUpCategoryFilter === "all" ||
                        item.category === topUpCategoryFilter
                    )
                    .map((item) => {
                      const isSelected = selectedTopUpKey === item.key;
                      return (
                        <div
                          key={item.key}
                          onClick={() => setSelectedTopUpKey(item.key)}
                          className={cn(
                            "p-3 rounded-xl border text-left cursor-pointer transition-all flex flex-col justify-between",
                            isSelected
                              ? "border-amber-500 bg-amber-50/70 dark:bg-amber-950/40 ring-1 ring-amber-500 shadow-xs"
                              : "hover:bg-muted/50 border-border"
                          )}
                        >
                          <div>
                            <div className="flex items-center justify-between">
                              <span className="font-bold text-xs text-foreground">
                                {item.name}
                              </span>
                              <Badge
                                variant="outline"
                                className="text-[9px] uppercase font-mono bg-muted/30"
                              >
                                {item.category}
                              </Badge>
                            </div>
                            <p className="text-[11px] text-muted-foreground mt-1">
                              {item.desc}
                            </p>
                          </div>
                          <p className="text-xs font-bold text-emerald-700 dark:text-emerald-400 font-mono mt-2">
                            Rp {Number(item.price || 0).toLocaleString("id-ID")}
                          </p>
                        </div>
                      );
                    })}
                </div>
              </div>

              <div className="space-y-1.5 pt-2 border-t">
                <Label className="font-semibold">Catatan Verifikasi Pembayaran (Opsional)</Label>
                <Input
                  value={topUpNotes}
                  onChange={(e) => setTopUpNotes(e.target.value)}
                  placeholder="Contoh: Bukti transfer BCA a.n Budi valid"
                  className="h-8 text-xs"
                />
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => setIsTopUpModalOpen(false)}>
                Batal
              </Button>
              <Button
                size="sm"
                onClick={handleApplyTopUp}
                disabled={applyingTopUp}
                className="bg-amber-600 hover:bg-amber-700 text-white font-semibold gap-1.5"
              >
                <Zap className="h-3.5 w-3.5" />
                {applyingTopUp ? "Menerapkan..." : "Terapkan Top-Up"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* DIALOG: BUAT AKUN STAF BARU DENGAN HAK AKSES MENU PER AKUN */}
        <Dialog open={isAddStaffOpen} onOpenChange={setIsAddStaffOpen}>
          <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <UserPlus className="h-5 w-5 text-emerald-600" />
                Tambah Akun Pengguna
              </DialogTitle>
              <DialogDescription>
                Buatkan akun login baru untuk <strong>{selectedClient.name}</strong> dan pilih menu apa saja yang boleh diakses akun ini.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 text-xs">
              <div className="space-y-1">
                <Label>Nama Lengkap Staf</Label>
                <Input
                  value={staffForm.name}
                  onChange={(e) => setStaffForm({ ...staffForm, name: e.target.value })}
                  placeholder="Contoh: Budi Santoso"
                  className="h-8 mt-1"
                />
              </div>

              <div className="space-y-1">
                <Label>Email Login</Label>
                <Input
                  type="email"
                  value={staffForm.email}
                  onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })}
                  placeholder="nama@perusahaan.com"
                  className="h-8 mt-1 font-mono"
                />
              </div>

              <div className="space-y-1">
                <Label>Password Awal</Label>
                <Input
                  type="password"
                  value={staffForm.password}
                  onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })}
                  className="h-8 mt-1 font-mono"
                />
              </div>

              <div className="space-y-1">
                <Label>Tag / Label Jabatan</Label>
                <Input
                  value={staffForm.role}
                  onChange={(e) => setStaffForm({ ...staffForm, role: e.target.value })}
                  placeholder="contoh: Marketing, Direktur, dll."
                  className="h-8 mt-1"
                />
                <p className="text-[10px] text-muted-foreground">
                  Ketik bebas sebagai tag penanda posisi. Akses menu sepenuhnya diatur melalui checklist di bawah.
                </p>
              </div>

              {/* Checklist Hak Akses Menu Khusus Akun Ini */}
              <div className="pt-2 border-t space-y-2">
                <div className="flex items-center justify-between">
                  <div>
                    <Label className="font-bold text-foreground">Hak Akses Menu Akun Ini</Label>
                    <p className="text-[11px] text-muted-foreground">
                      Pilih modul yang boleh dibuka oleh staf ini.
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-[10px] h-6 px-2 text-emerald-600"
                    onClick={() => {
                      if (staffForm.allowedMenus.length === tenantActiveModules.length) {
                        setStaffForm({ ...staffForm, allowedMenus: [] });
                      } else {
                        setStaffForm({ ...staffForm, allowedMenus: tenantActiveModules.map((m) => m.key) });
                      }
                    }}
                  >
                    {staffForm.allowedMenus.length === tenantActiveModules.length ? "Batal Pilih Semua" : "Pilih Semua"}
                  </Button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-xl border bg-muted/20">
                  {tenantActiveModules.map((m) => {
                    const isChecked = staffForm.allowedMenus.includes(m.key);
                    return (
                      <div
                        key={m.key}
                        onClick={() => {
                          const updated = isChecked
                            ? staffForm.allowedMenus.filter((k) => k !== m.key)
                            : [...staffForm.allowedMenus, m.key];
                          setStaffForm({ ...staffForm, allowedMenus: updated });
                        }}
                        className={`p-2.5 rounded-lg border flex items-center justify-between cursor-pointer transition-colors ${
                          isChecked
                            ? "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-500 text-emerald-950 dark:text-emerald-200"
                            : "bg-background border-border text-muted-foreground opacity-70"
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <m.icon className="h-3.5 w-3.5" />
                          <span className="text-xs font-medium">{m.label}</span>
                        </div>
                        <div className={`h-4 w-4 rounded border flex items-center justify-center ${isChecked ? "bg-emerald-600 border-emerald-600 text-white" : "border-input"}`}>
                          {isChecked && <Check className="h-3 w-3 stroke-[3]" />}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => setIsAddStaffOpen(false)}>Batal</Button>
              <Button size="sm" onClick={handleCreateStaff} className="bg-emerald-600 hover:bg-emerald-700 text-white">
                Buat Akun Staf
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* DIALOG: EDIT AKUN STAF & HAK AKSES MENU */}
        <Dialog open={isEditStaffOpen} onOpenChange={setIsEditStaffOpen}>
          <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Edit2 className="h-4 w-4 text-emerald-600" />
                Edit Akun &amp; Hak Akses Menu
              </DialogTitle>
              <DialogDescription>
                Ubah informasi profil, role, menu yang boleh diakses, atau reset password akun ini.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 text-xs">
              <div className="space-y-1">
                <Label>Nama Lengkap</Label>
                <Input
                  value={editStaffForm.name}
                  onChange={(e) => setEditStaffForm({ ...editStaffForm, name: e.target.value })}
                  className="h-8 mt-1"
                />
              </div>

              <div className="space-y-1">
                <Label>Email Login</Label>
                <Input
                  type="email"
                  value={editStaffForm.email}
                  onChange={(e) => setEditStaffForm({ ...editStaffForm, email: e.target.value })}
                  className="h-8 mt-1 font-mono"
                />
              </div>

              <div className="space-y-1">
                <Label>Reset Password Baru (Opsional)</Label>
                <Input
                  type="password"
                  placeholder="Kosongkan jika tidak ingin mengubah password"
                  value={editStaffForm.password}
                  onChange={(e) => setEditStaffForm({ ...editStaffForm, password: e.target.value })}
                  className="h-8 mt-1 font-mono"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Tag / Label Jabatan</Label>
                  <Input
                    value={editStaffForm.role}
                    onChange={(e) => setEditStaffForm({ ...editStaffForm, role: e.target.value })}
                    placeholder="contoh: Marketing, Direktur, dll."
                    className="h-8 mt-1"
                  />
                </div>
                <div className="space-y-1">
                  <Label>Status Akun</Label>
                  <Select value={editStaffForm.isActive ? "true" : "false"} onValueChange={(v) => setEditStaffForm({ ...editStaffForm, isActive: v === "true" })}>
                    <SelectTrigger size="sm" className="mt-1 h-8 w-full text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="text-xs">
                      <SelectItem value="true" className="text-xs">Aktif</SelectItem>
                      <SelectItem value="false" className="text-xs">Nonaktif / Suspended</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Checklist Hak Akses Menu Khusus Akun Ini */}
              <div className="pt-2 border-t space-y-2">
                <div className="flex items-center justify-between">
                  <div>
                    <Label className="font-bold text-foreground">Hak Akses Menu Akun Ini</Label>
                    <p className="text-[11px] text-muted-foreground">
                      Pilih modul yang boleh dibuka oleh staf ini.
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-[10px] h-6 px-2 text-emerald-600"
                    onClick={() => {
                      if (editStaffForm.allowedMenus.length === tenantActiveModules.length) {
                        setEditStaffForm({ ...editStaffForm, allowedMenus: [] });
                      } else {
                        setEditStaffForm({ ...editStaffForm, allowedMenus: tenantActiveModules.map((m) => m.key) });
                      }
                    }}
                  >
                    {editStaffForm.allowedMenus.length === tenantActiveModules.length ? "Batal Pilih Semua" : "Pilih Semua"}
                  </Button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-xl border bg-muted/20">
                  {tenantActiveModules.map((m) => {
                    const isChecked = editStaffForm.allowedMenus.includes(m.key);
                    return (
                      <div
                        key={m.key}
                        onClick={() => {
                          const updated = isChecked
                            ? editStaffForm.allowedMenus.filter((k) => k !== m.key)
                            : [...editStaffForm.allowedMenus, m.key];
                          setEditStaffForm({ ...editStaffForm, allowedMenus: updated });
                        }}
                        className={`p-2.5 rounded-lg border flex items-center justify-between cursor-pointer transition-colors ${
                          isChecked
                            ? "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-500 text-emerald-950 dark:text-emerald-200"
                            : "bg-background border-border text-muted-foreground opacity-70"
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <m.icon className="h-3.5 w-3.5" />
                          <span className="text-xs font-medium">{m.label}</span>
                        </div>
                        <div className={`h-4 w-4 rounded border flex items-center justify-center ${isChecked ? "bg-emerald-600 border-emerald-600 text-white" : "border-input"}`}>
                          {isChecked && <Check className="h-3 w-3 stroke-[3]" />}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => setIsEditStaffOpen(false)}>Batal</Button>
              <Button size="sm" onClick={handleUpdateStaff} className="bg-emerald-600 hover:bg-emerald-700 text-white">
                Simpan Perubahan
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* DIALOG: EDIT PROFIL KLIEN */}
        <Dialog open={isEditClientModalOpen} onOpenChange={setIsEditClientModalOpen}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Edit Informasi Perusahaan</DialogTitle>
              <DialogDescription>Perbarui data profil, kontak bisnis, dan konfigurasi bot klien.</DialogDescription>
            </DialogHeader>

            <div className="space-y-3 text-xs">
              <div>
                <Label>Nama Perusahaan</Label>
                <Input
                  value={editClientForm.name}
                  onChange={(e) => setEditClientForm({ ...editClientForm, name: e.target.value })}
                  className="h-8 mt-1"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Kategori Bisnis</Label>
                  <Select value={editClientForm.category} onValueChange={(v) => setEditClientForm({ ...editClientForm, category: v })}>
                    <SelectTrigger size="sm" className="mt-1 h-8 w-full text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="text-xs">
                      <SelectItem value="general" className="text-xs">General / UMKM</SelectItem>
                      <SelectItem value="properti" className="text-xs">Developer Properti</SelectItem>
                      <SelectItem value="transport" className="text-xs">Transportasi / Bus</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Nomor WhatsApp Bisnis</Label>
                  <Input
                    value={editClientForm.phone}
                    onChange={(e) => setEditClientForm({ ...editClientForm, phone: e.target.value })}
                    placeholder="6281234567890"
                    className="h-8 mt-1 font-mono"
                  />
                </div>
              </div>

              <div>
                <Label>Alamat Kantor</Label>
                <Input
                  value={editClientForm.address}
                  onChange={(e) => setEditClientForm({ ...editClientForm, address: e.target.value })}
                  className="h-8 mt-1"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Nama Agen Bot</Label>
                  <Input
                    value={editClientForm.agentName}
                    onChange={(e) => setEditClientForm({ ...editClientForm, agentName: e.target.value })}
                    className="h-8 mt-1"
                  />
                </div>
                <div>
                  <Label>Sesi WhatsApp (Session Name)</Label>
                  <Input
                    value={editClientForm.wahaSessionName}
                    onChange={(e) => setEditClientForm({ ...editClientForm, wahaSessionName: e.target.value })}
                    className="h-8 mt-1 font-mono"
                  />
                </div>
              </div>

              <div>
                <Label>Tone / Karakter Respon AI</Label>
                <Input
                  value={editClientForm.agentTone}
                  onChange={(e) => setEditClientForm({ ...editClientForm, agentTone: e.target.value })}
                  className="h-8 mt-1"
                />
              </div>

              <div>
                <Label>System Prompt Khusus</Label>
                <Textarea
                  value={editClientForm.systemPrompt}
                  onChange={(e) => setEditClientForm({ ...editClientForm, systemPrompt: e.target.value })}
                  rows={3}
                  className="mt-1 text-xs"
                />
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => setIsEditClientModalOpen(false)}>Batal</Button>
              <Button size="sm" onClick={handleSaveClientDetail} className="bg-emerald-600 hover:bg-emerald-700 text-white">
                Simpan Perubahan
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* DIALOG: EDIT HAK AKSES MENU KLIEN */}
        <Dialog open={isEditMenusModalOpen} onOpenChange={setIsEditMenusModalOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Hak Akses Modul Klien</DialogTitle>
              <DialogDescription>Pilih menu mana saja yang boleh digunakan oleh klien ini.</DialogDescription>
            </DialogHeader>

            <div className="space-y-2 py-2">
              {AVAILABLE_MODULES.map((m) => {
                const isChecked = editMenus.includes(m.key);
                return (
                  <div
                    key={m.key}
                    onClick={() => {
                      if (isChecked) {
                        setEditMenus(editMenus.filter((k) => k !== m.key));
                      } else {
                        setEditMenus([...editMenus, m.key]);
                      }
                    }}
                    className={`p-3 rounded-xl border flex items-center justify-between cursor-pointer transition-all ${
                      isChecked ? "border-emerald-600 bg-emerald-50 dark:bg-emerald-950/30" : "hover:bg-muted/50"
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <div className={`p-1.5 rounded-lg ${isChecked ? "bg-emerald-600 text-white" : "bg-muted text-muted-foreground"}`}>
                        <m.icon className="h-4 w-4" />
                      </div>
                      <div>
                        <p className="font-semibold text-xs text-foreground">{m.label}</p>
                        <p className="text-[10px] text-muted-foreground">{m.desc}</p>
                      </div>
                    </div>
                    <div className={`h-5 w-5 rounded-md border flex items-center justify-center ${isChecked ? "bg-emerald-600 border-emerald-600 text-white" : "border-input"}`}>
                      {isChecked && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                    </div>
                  </div>
                );
              })}
            </div>

            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => setIsEditMenusModalOpen(false)}>Batal</Button>
              <Button size="sm" onClick={handleSaveMenus} className="bg-emerald-600 hover:bg-emerald-700 text-white">
                Simpan Hak Akses
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <ConfirmDialog
          open={deleteConfirmState.open}
          onOpenChange={(open) => setDeleteConfirmState((prev) => ({ ...prev, open }))}
          title={deleteConfirmState.title}
          description={deleteConfirmState.description}
          confirmLabel="Ya, Hapus"
          onConfirm={deleteConfirmState.onConfirm}
        />

        <TenantReadOnlyPreviewDialog
          previewTarget={previewTarget}
          onClose={() => setPreviewTarget(null)}
        />
      </div>
    );
  }

  // =========================================================================
  // VIEW 1: DAFTAR KLIEN RINGKAS (CLEAN LIST VIEW)
  // =========================================================================
  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* Header Halaman Utama */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-foreground">Kelola Klien &amp; Bisnis</h2>
          <p className="text-sm text-muted-foreground">
            Daftar perusahaan/klien platform. Klik pada perusahaan untuk melihat detail lengkap dan mengelola staf.
          </p>
        </div>

        <Button
          size="sm"
          className="bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm text-xs gap-1.5 font-semibold h-9 px-4"
          onClick={() => setIsAddModalOpen(true)}
        >
          <Plus className="h-4 w-4" /> Tambah Perusahaan Baru
        </Button>
      </div>

      {/* Filter / Search Bar */}
      <Card className="p-3 shadow-xs">
        <div className="relative max-w-md">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari nama perusahaan, kategori, atau email manager..."
            className="pl-8 h-9 text-xs"
          />
        </div>
      </Card>

      {/* Daftar Klien Ringkas */}
      {loading ? (
        <div className="py-20 text-center text-xs text-muted-foreground">Memuat data klien...</div>
      ) : filteredClients.length === 0 ? (
        <Card className="p-12 text-center text-xs text-muted-foreground">
          Tidak ada klien yang cocok dengan pencarian Anda.
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3">
          {filteredClients.map((client) => {
            const manager = client.users?.find((u: any) => u.role === "manager") || client.users?.[0];
            const staffCount = client.users?.length || 0;
            const categoryBadgeColor =
              client.category === "properti"
                ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                : client.category === "transport"
                ? "bg-blue-100 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
                : "bg-purple-100 text-purple-800 dark:bg-purple-950/50 dark:text-purple-300";

            return (
              <Card
                key={client.id}
                className="p-4 transition-all hover:border-emerald-500/60 hover:shadow-xs group cursor-pointer"
                onClick={() => fetchClientDetail(client.id)}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  {/* Info Dasar Perusahaan */}
                  <div className="flex items-center gap-3.5">
                    <div className="h-12 w-12 rounded-xl bg-muted group-hover:bg-emerald-50 dark:group-hover:bg-emerald-950/50 text-foreground group-hover:text-emerald-600 transition-colors flex items-center justify-center font-bold text-lg border shadow-2xs">
                      {client.name.charAt(0).toUpperCase()}
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="font-bold text-base text-foreground group-hover:text-emerald-600 transition-colors">
                          {client.name}
                        </h3>
                        <Badge variant="secondary" className={`text-[10px] font-medium capitalize ${categoryBadgeColor}`}>
                          {client.category || "General"}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground mt-1">
                        <span className="flex items-center gap-1">
                          <Users className="h-3.5 w-3.5" />
                          {manager ? `${manager.name} (${manager.email})` : "Belum ada manager"}
                        </span>
                        {manager && <AccountSourceBadge authSource={manager.authSource} />}
                        <span>•</span>
                        <span className="font-semibold text-foreground">
                          {staffCount} Akun
                        </span>
                        <span>•</span>
                        <Badge
                          variant="outline"
                          className={cn(
                            "text-[10px] font-bold",
                            client.quota?.plan
                              ? "bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950 dark:text-emerald-300"
                              : "bg-muted/60 text-amber-700 dark:text-amber-400 border-amber-300/60"
                          )}
                        >
                          {client.quota?.plan
                            ? (client.quota?.planName || client.quota?.plan)
                            : "Tanpa Paket"}
                        </Badge>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          MAU: {(client.quota?.mauUsed || 0).toLocaleString()}/{(client.quota?.maxMau || 0).toLocaleString()}
                        </span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          AI: {(client.quota?.aiResponsesUsed || 0).toLocaleString()}/{(client.quota?.maxAiResponses || 0).toLocaleString()}
                        </span>
                        <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
                          Token: {(client.quota?.tokensUsed || 0).toLocaleString()} tk (~Rp {(client.quota?.estimatedCostIdr || 0).toLocaleString()})
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Tombol Aksi Cepat */}
                  <div className="flex items-center gap-2 self-end sm:self-center shrink-0" onClick={(e) => e.stopPropagation()}>
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-xs h-8 text-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 border-emerald-600/30 gap-1 font-medium"
                      onClick={() => {
                        const m = client.users?.find((u: any) => u.role === "manager") || client.users?.[0];
                        handleOpenPreview(client, m);
                      }}
                    >
                      <Eye className="h-3.5 w-3.5" /> Pratinjau
                    </Button>
                    <Button
                      size="sm"
                      className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-8 gap-1 shadow-2xs font-semibold"
                      onClick={() => fetchClientDetail(client.id)}
                    >
                      Detail <ArrowRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* DIALOG: TAMBAH KLIEN BARU */}
      <Dialog open={isAddModalOpen} onOpenChange={setIsAddModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Building2 className="h-5 w-5 text-emerald-600" />
              Tambah Perusahaan Klien Baru
            </DialogTitle>
            <DialogDescription>
              Buat perusahaan klien baru beserta akun manager untuk mengelolanya.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 text-xs">
            <div>
              <Label>Nama Perusahaan / Bisnis</Label>
              <Input
                value={addForm.companyName}
                onChange={(e) => setAddForm({ ...addForm, companyName: e.target.value })}
                placeholder="Contoh: PT Harmoni Land Properti"
                className="h-8 mt-1"
              />
            </div>

            <div>
              <Label>Kategori Bisnis</Label>
              <Select
                value={addForm.category}
                onValueChange={(v) => {
                  const base = ["chatbot", "products", "knowledge", "crm", "followup", "overview", "settings"];
                  const extra = v === "properti" ? ["availability"] : v === "transport" ? ["bus_layout"] : [];
                  setAddForm({ ...addForm, category: v, enabledMenus: [...base, ...extra] });
                }}
              >
                <SelectTrigger size="sm" className="mt-1 h-8 w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="text-xs">
                  <SelectItem value="general" className="text-xs">General / UMKM</SelectItem>
                  <SelectItem value="properti" className="text-xs">Developer Properti</SelectItem>
                  <SelectItem value="transport" className="text-xs">Transportasi / Bus</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="pt-2 border-t space-y-1.5">
              <span className="font-semibold text-foreground text-xs">Menu & Modul Default Klien:</span>
              <div className="flex flex-wrap gap-1.5 pt-1">
                <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300 text-[10px]">
                  ✓ Bot WhatsApp
                </Badge>
                <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300 text-[10px]">
                  ✓ Katalog Produk
                </Badge>
                <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300 text-[10px]">
                  ✓ Knowledge Base
                </Badge>
                <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300 text-[10px]">
                  ✓ Pelanggan (CRM)
                </Badge>
                <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300 text-[10px]">
                  ✓ Follow-Up Otomatis
                </Badge>
                {addForm.category === "properti" && (
                  <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-300 text-[10px]">
                    ✓ Siteplan Properti
                  </Badge>
                )}
                {addForm.category === "transport" && (
                  <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-300 text-[10px]">
                    ✓ Denah Kursi Bus
                  </Badge>
                )}
              </div>
            </div>

            <div className="pt-2 border-t space-y-2">
              <span className="font-semibold text-foreground">Akun Manager Utama</span>
              <div>
                <Label>Nama Manager</Label>
                <Input
                  value={addForm.managerName}
                  onChange={(e) => setAddForm({ ...addForm, managerName: e.target.value })}
                  placeholder="Contoh: Budi Pratama"
                  className="h-8 mt-1"
                />
              </div>

              <div>
                <Label>Email Manager</Label>
                <Input
                  type="email"
                  value={addForm.managerEmail}
                  onChange={(e) => setAddForm({ ...addForm, managerEmail: e.target.value })}
                  placeholder="manager@perusahaan.com"
                  className="h-8 mt-1 font-mono"
                />
              </div>

              <div className="rounded-md border border-border/60 bg-muted/30 p-2.5 text-[11px] text-muted-foreground">
                Login memakai akun ZAF Console (email yang sama). Tidak ada password lokal —
                pastikan manager sudah punya akun di ZAF Console sebelum mengaktifkan trial ini.
              </div>
            </div>
          </div>

            <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setIsAddModalOpen(false)}>Batal</Button>
            <Button size="sm" onClick={handleCreateClient} className="bg-emerald-600 hover:bg-emerald-700 text-white">
              Buat Akun Trial 14 Hari
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* DIALOG: SUKSES GENERATE TRIAL KLIEN (ONE-CLICK COPY WHATSAPP) */}
      <Dialog
        open={Boolean(createdTrialInfo?.open)}
        onOpenChange={(open) => !open && setCreatedTrialInfo(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-emerald-600">
              <Sparkles className="h-5 w-5" />
              Akun Trial 14 Hari Berhasil Dibuat!
            </DialogTitle>
            <DialogDescription>
              Klien langsung aktif dengan paket Lite (300 MAU, 1.000 respons AI, 1 nomor WhatsApp).
            </DialogDescription>
          </DialogHeader>

          {createdTrialInfo && (
            <div className="space-y-3 text-xs">
              <div className="rounded-lg border border-border/80 bg-muted/40 p-3.5 space-y-2">
                <div className="flex justify-between items-center text-muted-foreground">
                  <span>Perusahaan:</span>
                  <span className="font-semibold text-foreground">{createdTrialInfo.companyName}</span>
                </div>
                <div className="flex justify-between items-center text-muted-foreground">
                  <span>Email Login:</span>
                  <span className="font-mono font-semibold text-foreground">{createdTrialInfo.email}</span>
                </div>
                <div className="flex justify-between items-center text-muted-foreground">
                  <span>Login:</span>
                  <span className="font-semibold text-foreground">Akun ZAF Console (email sama)</span>
                </div>
                <div className="flex justify-between items-center text-muted-foreground">
                  <span>Masa Berlaku:</span>
                  <Badge variant="outline" className="text-emerald-600 border-emerald-500/40 font-mono text-[11px]">
                    14 Hari (s/d {createdTrialInfo.expiresAt})
                  </Badge>
                </div>
              </div>

              <div className="rounded-md border bg-background p-2.5 text-[11px] text-muted-foreground font-mono whitespace-pre-wrap max-h-36 overflow-y-auto">
                {createdTrialInfo.welcomeMessage}
              </div>
            </div>
          )}

          <DialogFooter className="flex-col sm:flex-row gap-2">
            <Button
              className="w-full sm:w-auto bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5"
              onClick={() => {
                if (createdTrialInfo?.welcomeMessage) {
                  navigator.clipboard.writeText(createdTrialInfo.welcomeMessage);
                  toast.success("Pesan WhatsApp berhasil disalin! Silakan paste ke chat calon klien.");
                }
              }}
            >
              <Copy className="h-4 w-4" />
              Salin Pesan WhatsApp
            </Button>
            <Button
              variant="outline"
              onClick={() => setCreatedTrialInfo(null)}
            >
              Selesai
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteConfirmState.open}
        onOpenChange={(open) => setDeleteConfirmState((prev) => ({ ...prev, open }))}
        title={deleteConfirmState.title}
        description={deleteConfirmState.description}
        confirmLabel="Ya, Hapus"
        onConfirm={deleteConfirmState.onConfirm}
      />

      <TenantReadOnlyPreviewDialog
        previewTarget={previewTarget}
        onClose={() => setPreviewTarget(null)}
      />
    </div>
  );
}
