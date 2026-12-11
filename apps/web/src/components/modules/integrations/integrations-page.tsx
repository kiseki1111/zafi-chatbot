"use client";

import { useEffect, useState, useCallback } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAuthStore } from "@/lib/auth-store";
import {
  Blocks,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  ShieldCheck,
  Building2,
  Coins,
  Users,
  ArrowUpRight,
  Clock,
} from "lucide-react";
import { toast } from "sonner";

type ConnectionStatus = "CHECKING" | "CONNECTED" | "DISABLED" | "OFFLINE";

interface HrisStatusState {
  status: ConnectionStatus;
  totalKaryawanAktif: number;
  latencyMs: number;
  lastChecked: string;
}

export function IntegrationsPage() {
  const { user } = useAuthStore();
  const [isPinging, setIsPinging] = useState(false);
  const [hrisState, setHrisState] = useState<HrisStatusState>({
    status: "CHECKING",
    totalKaryawanAktif: 0,
    latencyMs: 0,
    lastChecked: "Memeriksa...",
  });

  const isLocal =
    typeof window !== "undefined" &&
    (window.location.hostname.includes("localhost") ||
      window.location.hostname.includes("127.0.0.1"));
  const consolePortalUrl = isLocal
    ? "http://localhost:17341"
    : "https://console.zafii.tech";

  const checkConnection = useCallback(async (showToast: boolean) => {
    setIsPinging(true);
    try {
      const res = await fetch("/api/v1/hris/health", {
        signal: AbortSignal.timeout(6000),
      });
      const json = await res.json().catch(() => ({}));
      const payload = json?.data !== undefined ? json.data : json;
      const isOk = payload?.status === "CONNECTED";
      const isDisabled = payload?.status === "DISABLED";
      const latency = Number(payload?.latencyMs) || 0;
      const employees = Number(payload?.totalKaryawanAktif) || 0;

      const nextStatus: ConnectionStatus = isOk
        ? "CONNECTED"
        : isDisabled
          ? "DISABLED"
          : "OFFLINE";

      setHrisState({
        status: nextStatus,
        totalKaryawanAktif: employees,
        latencyMs: latency,
        lastChecked: new Date().toLocaleTimeString("id-ID", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        }),
      });

      if (showToast) {
        if (isOk) {
          toast.success(
            `Koneksi ZAF HRIS terhubung (${employees} karyawan aktif, ${latency} ms).`,
          );
        } else if (isDisabled) {
          toast.info("Integrasi HRIS belum diaktifkan di ZAF Console.");
        } else {
          toast.error("Layanan HRIS sedang tidak dapat dihubungi.");
        }
      }
    } catch {
      setHrisState((prev) => ({
        ...prev,
        status: "OFFLINE",
        lastChecked: "Gagal memeriksa",
      }));
      if (showToast) {
        toast.error("Gagal memeriksa koneksi ke platform.");
      }
    } finally {
      setIsPinging(false);
    }
  }, []);

  useEffect(() => {
    checkConnection(false);
  }, [checkConnection]);

  const isSsoConnected = Boolean(user?.tenantId) && user?.hasSubscription !== false;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2.5">
            <Blocks className="h-6 w-6 text-emerald-600" />
            Integrasi Sistem (HRIS &amp; Accounting)
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Status koneksi akun Anda dengan layanan ekosistem ZAF secara real-time.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => checkConnection(true)}
          disabled={isPinging}
          className="gap-2 text-xs self-start sm:self-auto"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isPinging ? "animate-spin" : ""}`} />
          Periksa Koneksi
        </Button>
      </div>

      {/* Card Utama: Status Koneksi ke Platform ZAF Console */}
      <Card data-motion="panel" className="border-emerald-500/25 bg-gradient-to-br from-emerald-500/[0.06] via-card to-card shadow-xs">
        <CardContent className="p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-4">
              <div className="h-12 w-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/25 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <ShieldCheck className="h-6 w-6" />
              </div>
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-foreground">
                    Akun Terhubung ke Platform ZAF Console
                  </h2>
                  <Badge
                    variant="secondary"
                    className={
                      isSsoConnected
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25"
                        : "bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/25"
                    }
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full mr-1.5 ${
                        isSsoConnected ? "bg-emerald-500 animate-pulse" : "bg-amber-500"
                      }`}
                    />
                    {isSsoConnected ? "Terhubung" : "Menunggu Aktivasi"}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Akun{" "}
                  <span className="font-medium text-foreground">
                    {user?.name || user?.email}
                  </span>{" "}
                  ({user?.email}) sudah tersinkron otomatis dengan{" "}
                  <span className="font-medium text-foreground">ZAF Console</span>.
                  Perubahan paket dan layanan akan langsung aktif tanpa perlu pengaturan manual.
                </p>
              </div>
            </div>

            <Button asChild variant="outline" size="sm" className="shrink-0 gap-1.5 text-xs">
              <a href={consolePortalUrl} target="_blank" rel="noopener noreferrer">
                <span>Buka ZAF Console</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </a>
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Kartu Layanan Terhubung */}
      <div data-motion="group" className="grid md:grid-cols-2 gap-4">
        {/* ZAF HRIS */}
        <Card className="border border-border/80 shadow-xs">
          <CardHeader className="pb-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                  <Building2 className="h-5 w-5" />
                </div>
                <div>
                  <CardTitle className="text-base">ZAF HRIS</CardTitle>
                  <CardDescription className="text-xs">
                    Presensi, Cuti, Karyawan &amp; Slip Gaji
                  </CardDescription>
                </div>
              </div>

              {hrisState.status === "CONNECTED" ? (
                <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25 hover:bg-emerald-500/15">
                  <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                  Terhubung
                </Badge>
              ) : hrisState.status === "CHECKING" ? (
                <Badge variant="secondary">
                  <RefreshCw className="h-3 w-3 mr-1 animate-spin" />
                  Memeriksa
                </Badge>
              ) : hrisState.status === "DISABLED" ? (
                <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/25 hover:bg-amber-500/15">
                  Belum Aktif
                </Badge>
              ) : (
                <Badge className="bg-rose-500/15 text-rose-700 dark:text-rose-400 border border-rose-500/25 hover:bg-rose-500/15">
                  <AlertCircle className="h-3.5 w-3.5 mr-1" />
                  Offline
                </Badge>
              )}
            </div>
          </CardHeader>

          <CardContent className="space-y-4 text-xs">
            <p className="text-muted-foreground leading-relaxed">
              Asisten AI terhubung otomatis ke data karyawan, sisa cuti, rekap presensi, dan slip gaji perusahaan Anda.
            </p>

            <div className="grid grid-cols-2 gap-3 rounded-xl bg-muted/40 border border-border/60 p-3.5">
              <div className="space-y-0.5">
                <span className="text-muted-foreground flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5" />
                  Karyawan Aktif
                </span>
                <p className="text-sm font-semibold text-foreground">
                  {hrisState.status === "CONNECTED"
                    ? `${hrisState.totalKaryawanAktif} Orang`
                    : "-"}
                </p>
              </div>
              <div className="space-y-0.5">
                <span className="text-muted-foreground flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5" />
                  Terakhir Diperiksa
                </span>
                <p className="text-sm font-semibold text-foreground">
                  {hrisState.lastChecked}
                  {hrisState.status === "CONNECTED" && hrisState.latencyMs > 0
                    ? ` (${hrisState.latencyMs} ms)`
                    : ""}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* ZAF Accounting */}
        <Card className="border border-border/80 shadow-xs">
          <CardHeader className="pb-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <Coins className="h-5 w-5" />
                </div>
                <div>
                  <CardTitle className="text-base">ZAF Accounting</CardTitle>
                  <CardDescription className="text-xs">
                    Laporan Kas, Pengeluaran &amp; Invoice
                  </CardDescription>
                </div>
              </div>

              <Badge variant="secondary" className="text-muted-foreground">
                Segera Hadir
              </Badge>
            </div>
          </CardHeader>

          <CardContent className="space-y-4 text-xs">
            <p className="text-muted-foreground leading-relaxed">
              Koneksi otomatis ke data kas dan invoice perusahaan akan aktif setelah layanan Accounting diaktifkan di ZAF Console.
            </p>

            <div className="rounded-xl bg-muted/40 border border-border/60 p-3.5 text-muted-foreground">
              Belum ada paket Accounting yang tertaut pada akun perusahaan ini.
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
