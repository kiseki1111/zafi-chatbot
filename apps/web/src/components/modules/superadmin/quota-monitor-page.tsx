"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Progress } from "@/components/ui/progress";
import { useAppStore } from "@/lib/app-store";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  Activity, RefreshCw, AlertTriangle, CheckCircle2,
  TrendingUp, Users, Zap, Building2, ArrowRight, Search,
} from "lucide-react";

interface QuotaClient {
  id: string;
  name: string;
  plan: string | null;
  planName?: string;
  maxMau: number;
  maxAiResponses: number;
  mauUsed: number | null;
  aiUsed: number | null;
  mauPercent: number | null;
  aiPercent: number | null;
  mauError?: boolean;
  aiError?: boolean;
  usageUnavailable?: boolean;
  usageStatus?: "ok" | "partial" | "unavailable";
  instances: number;
}

export function QuotaMonitorPage() {
  const { setView } = useAppStore();
  const [clients, setClients] = useState<QuotaClient[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const fetchQuotaOverview = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/v1/platform/quota-overview");
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(json?.message || `Gagal memuat data kuota (HTTP ${res.status})`);
      }
      const list = json && typeof json === "object" && "data" in json ? json.data : json;
      if (!Array.isArray(list)) {
        throw new Error("Format respons data kuota platform tidak valid");
      }
      setClients(list);
    } catch (err: any) {
      const msg = err?.message || "Gagal mengambil data kuota platform";
      setClients([]);
      setLoadError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchQuotaOverview();
  }, []);

  // Filter klien yang hampir habis (>80%) hanya dari metrik valid
  const nearLimit = clients.filter(
    (c) =>
      (!c.mauError && typeof c.mauPercent === "number" && c.maxMau > 0 && c.mauPercent >= 80) ||
      (!c.aiError && typeof c.aiPercent === "number" && c.maxAiResponses > 0 && c.aiPercent >= 80)
  );

  const clientsWithMetricError = clients.filter(
    (c) =>
      c.usageUnavailable ||
      c.mauError ||
      c.aiError ||
      typeof c.mauUsed !== "number" ||
      typeof c.aiUsed !== "number"
  );

  const q = search.trim().toLowerCase();
  const filteredClients = q
    ? clients.filter((c) => {
        const planLabel = (c.planName || c.plan || "").toLowerCase();
        return c.name.toLowerCase().includes(q) || planLabel.includes(q);
      })
    : clients;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Pemantauan Kuota & Penggunaan</h2>
          <p className="text-xs text-muted-foreground">
            Monitor kapasitas Monthly Active Users (MAU) dan kuota respons AI per perusahaan klien
          </p>
        </div>
        <Button onClick={fetchQuotaOverview} variant="outline" size="sm" className="h-8 text-xs gap-1.5" disabled={loading}>
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} /> Refresh
        </Button>
      </div>

      <div className="relative max-w-sm">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          placeholder="Cari nama klien atau paket..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="pl-9 text-xs"
        />
      </div>

      {/* Error banner jika sebagian metrik tenant gagal dihitung */}
      {!loading && !loadError && clientsWithMetricError.length > 0 && (
        <div className="p-4 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/40 text-rose-900 dark:text-rose-200 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" />
          <div className="text-xs space-y-1">
            <p className="font-bold">
              Metrik Penggunaan Tidak Tersedia untuk {clientsWithMetricError.length} Klien
            </p>
            <p className="opacity-90">
              Sebagian query penggunaan gagal dijalankan di server. Nilai yang gagal ditandai sebagai tidak tersedia agar tidak disalahartikan sebagai 0.
            </p>
          </div>
        </div>
      )}

      {/* Warning banner jika ada klien hampir over-quota */}
      {nearLimit.length > 0 && (
        <div className="p-4 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="text-xs space-y-1">
            <p className="font-bold">
              Perhatian: {nearLimit.length} Klien Mendekati / Melebihi Batas Kuota (&gt;80%)
            </p>
            <p className="opacity-90">
              Klien ini berpotensi mengalami pemutusan auto-reply jika kuota habis. Pertimbangkan untuk upgrade paket langganan mereka.
            </p>
          </div>
        </div>
      )}

      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <Card key={i} className="p-5 space-y-3">
              <div className="flex justify-between items-center">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-5 w-20 rounded-full" />
              </div>
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-full" />
            </Card>
          ))}
        </div>
      ) : loadError ? (
        <Card className="p-8 border-rose-300 bg-rose-50/50 dark:bg-rose-950/20 text-center space-y-3">
          <AlertTriangle className="h-8 w-8 text-rose-600 mx-auto" />
          <div className="space-y-1">
            <p className="text-sm font-bold text-rose-800 dark:text-rose-200">
              Data Kuota Platform Tidak Tersedia
            </p>
            <p className="text-xs text-rose-700 dark:text-rose-300">{loadError}</p>
          </div>
          <Button onClick={fetchQuotaOverview} variant="outline" size="sm" className="h-8 text-xs gap-1.5 border-rose-300">
            <RefreshCw className="h-3.5 w-3.5" /> Coba Lagi
          </Button>
        </Card>
      ) : filteredClients.length === 0 ? (
        <Card className="p-12 text-center text-xs text-muted-foreground">
          {q ? "Tidak ada klien yang cocok dengan pencarian." : "Belum ada perusahaan klien yang terdaftar."}
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {filteredClients.map((c) => {
            const mauUnavailable = c.mauError || typeof c.mauUsed !== "number" || typeof c.mauPercent !== "number";
            const aiUnavailable = c.aiError || typeof c.aiUsed !== "number" || typeof c.aiPercent !== "number";
            const mauPercent = typeof c.mauPercent === "number" ? c.mauPercent : 0;
            const aiPercent = typeof c.aiPercent === "number" ? c.aiPercent : 0;
            const isNearMau = !mauUnavailable && c.maxMau > 0 && mauPercent >= 80;
            const isNearAi = !aiUnavailable && c.maxAiResponses > 0 && aiPercent >= 80;

            return (
              <Card key={c.id} className="p-5 space-y-4">
                <div className="flex items-center justify-between border-b pb-3 gap-2">
                  <div className="space-y-0.5 min-w-0">
                    <p className="font-bold text-sm text-foreground flex items-center gap-2">
                      <Building2 className="h-4 w-4 text-emerald-600 shrink-0" />
                      <span className="truncate">{c.name}</span>
                    </p>
                    <p className="text-[10px] text-muted-foreground">
                      {c.instances} Sesi WhatsApp tertaut
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {(mauUnavailable || aiUnavailable) && (
                      <Badge
                        variant="outline"
                        className="text-[10px] font-bold bg-rose-50 text-rose-700 border-rose-300 dark:bg-rose-950 dark:text-rose-300"
                      >
                        Metrik Error
                      </Badge>
                    )}
                    <Badge
                      variant="outline"
                      className={cn(
                        "uppercase text-[10px] font-bold",
                        c.plan
                          ? "bg-muted/40"
                          : "bg-amber-50 text-amber-700 border-amber-300 dark:bg-amber-950 dark:text-amber-300"
                      )}
                    >
                      Paket: {c.plan || "Tanpa Paket"}
                    </Badge>
                  </div>
                </div>

                {/* MAU Progress */}
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs gap-2">
                    <span className="text-muted-foreground flex items-center gap-1">
                      <Users className="h-3 w-3" /> Pengguna Aktif (MAU)
                    </span>
                    {mauUnavailable ? (
                      <span className="font-mono text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                        Tidak tersedia / gagal memuat
                      </span>
                    ) : (
                      <span className="font-mono text-[11px] font-semibold">
                        {c.mauUsed} / {c.maxMau > 0 ? c.maxMau.toLocaleString("id-ID") : "Belum diatur"} ({mauPercent}%)
                      </span>
                    )}
                  </div>
                  <div className="h-2 w-full bg-muted rounded-full overflow-hidden">
                    {mauUnavailable ? (
                      <div className="h-full w-full bg-rose-200 dark:bg-rose-950/70" />
                    ) : (
                      <div
                        className={`h-full transition-all ${
                          isNearMau ? "bg-rose-500" : "bg-emerald-500"
                        }`}
                        style={{ width: `${Math.min(mauPercent, 100)}%` }}
                      />
                    )}
                  </div>
                </div>

                {/* AI Responses Progress */}
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs gap-2">
                    <span className="text-muted-foreground flex items-center gap-1">
                      <Zap className="h-3 w-3" /> Respons AI Bulanan
                    </span>
                    {aiUnavailable ? (
                      <span className="font-mono text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                        Tidak tersedia / gagal memuat
                      </span>
                    ) : (
                      <span className="font-mono text-[11px] font-semibold">
                        {c.aiUsed} / {c.maxAiResponses > 0 ? c.maxAiResponses.toLocaleString("id-ID") : "Belum diatur"} ({aiPercent}%)
                      </span>
                    )}
                  </div>
                  <div className="h-2 w-full bg-muted rounded-full overflow-hidden">
                    {aiUnavailable ? (
                      <div className="h-full w-full bg-rose-200 dark:bg-rose-950/70" />
                    ) : (
                      <div
                        className={`h-full transition-all ${
                          isNearAi ? "bg-rose-500" : "bg-indigo-500"
                        }`}
                        style={{ width: `${Math.min(aiPercent, 100)}%` }}
                      />
                    )}
                  </div>
                </div>

                <div className="pt-1 flex justify-end">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setView("clients")}
                    className="h-7 text-xs text-emerald-600 gap-1"
                  >
                    Kelola Kuota di Klien <ArrowRight className="h-3 w-3" />
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
