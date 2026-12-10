"use client";

import { useEffect, useRef, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Smartphone, RefreshCw, QrCode, LogOut, CheckCircle2,
  XCircle, AlertTriangle, ShieldCheck, Power, Search, Activity,
} from "lucide-react";

const MAX_STATUS_POLL_MS = 180_000;

interface InstanceItem {
  id?: string;
  name?: string;
  instanceName?: string;
  status: string;
  phone?: string;
  profileName?: string;
  tenantId?: string | null;
  messagesCount?: number;
  tokensUsed?: number;
  estimatedCostIdr?: number;
  lastWebhookAt?: string | null;
  lastWebhookEvent?: string | null;
  dbStats?: any;
}

export function WahaMonitorPage() {
  const [instances, setInstances] = useState<InstanceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [qrCodeData, setQrCodeData] = useState<{ id: string; url: string } | null>(null);
  const [sessionToLogout, setSessionToLogout] = useState<string | null>(null);
  const [connectingSession, setConnectingSession] = useState<string | null>(null);
  const [connectedSession, setConnectedSession] = useState<{ id: string; phone?: string; name?: string } | null>(null);
  const [actionLoading, setActionLoading] = useState<Record<string, boolean>>({});
  const qrOpenRef = useRef(false);
  useEffect(() => {
    qrOpenRef.current = Boolean(qrCodeData);
  }, [qrCodeData]);

  const fetchInstances = async () => {
    setLoading(true);
    try {
      // Superadmin request tanpa filter tenantId mengambil semua sesi
      const res = await fetch("/api/v1/waha/instances");
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = await res.json();
      const list = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];
      setInstances(list);
    } catch {
      toast.error("Gagal mengambil daftar sesi WhatsApp");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchInstances();
  }, []);

  // Bounded polling status koneksi WhatsApp saat QR aktif atau saat modal ditutup di latar belakang
  useEffect(() => {
    if (!connectingSession) return;

    let isMounted = true;
    let consecutiveErrors = 0;
    const deadline = Date.now() + MAX_STATUS_POLL_MS;

    const interval = setInterval(async () => {
      if (Date.now() >= deadline) {
        clearInterval(interval);
        if (isMounted) setConnectingSession(null);
        return;
      }
      if (typeof document !== "undefined" && document.hidden) {
        return;
      }
      try {
        const res = await fetch(`/api/v1/waha/instances/${connectingSession}/status`);
        if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 429) {
          clearInterval(interval);
          if (isMounted) setConnectingSession(null);
          return;
        }
        if (!res.ok) {
          consecutiveErrors += 1;
          if (consecutiveErrors >= 5) {
            clearInterval(interval);
            if (isMounted) setConnectingSession(null);
          }
          return;
        }
        consecutiveErrors = 0;
        const data = await res.json();
        const status = (data?.status || "").toUpperCase();

        if (status === "WORKING" || status === "CONNECTED") {
          clearInterval(interval);
          if (!isMounted) return;

          const phone = (data?.me?.id || data?.phone || "").replace(/@(c\.us|s\.whatsapp\.net)$/i, "");
          const profileName = data?.me?.pushName || data?.profileName || "";

          setConnectedSession({
            id: connectingSession,
            phone,
            name: profileName,
          });

          if (!qrOpenRef.current) {
            toast.success("WhatsApp Berhasil Terhubung", {
              description: `Nomor WhatsApp ${phone ? "(+" + phone + ")" : ""} pada sesi "${connectingSession}" sudah aktif.`,
              duration: 7000,
            });
          }

          setConnectingSession(null);
          fetchInstances();
        }
      } catch {
        consecutiveErrors += 1;
        if (consecutiveErrors >= 5) {
          clearInterval(interval);
          if (isMounted) setConnectingSession(null);
        }
      }
    }, 3000);

    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [connectingSession]);

  const handleScanQR = async (sessionName: string) => {
    try {
      setConnectingSession(sessionName);
      setConnectedSession(null);
      const res = await fetch(`/api/v1/waha/instances/${sessionName}/qr?t=${Date.now()}`, {
        cache: "no-store",
      });
      if (res.ok) {
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        setQrCodeData((prev) => {
          if (prev?.url) URL.revokeObjectURL(prev.url);
          return { id: sessionName, url };
        });
      } else {
        setConnectingSession(null);
        toast.info("QR Code belum siap. Coba klik Restart Sesi terlebih dahulu.");
      }
    } catch {
      setConnectingSession(null);
      toast.error("Gagal mengambil QR Code");
    }
  };

  const handleRestart = async (sessionName: string) => {
    setActionLoading((prev) => ({ ...prev, [sessionName]: true }));
    try {
      const res = await fetch(`/api/v1/waha/instances/${sessionName}/restart`, { method: "POST" });
      if (res.ok) {
        toast.success(`Sesi ${sessionName} berhasil di-restart`);
        setTimeout(fetchInstances, 2000);
      } else {
        toast.error("Gagal me-restart sesi");
      }
    } catch {
      toast.error("Kesalahan jaringan");
    } finally {
      setActionLoading((prev) => ({ ...prev, [sessionName]: false }));
    }
  };

  const handleLogout = (sessionName: string) => {
    setSessionToLogout(sessionName);
  };

  const confirmLogout = async () => {
    if (!sessionToLogout) return;
    const sessionName = sessionToLogout;
    setActionLoading((prev) => ({ ...prev, [sessionName]: true }));
    try {
      const res = await fetch(`/api/v1/waha/instances/${sessionName}/logout`, { method: "POST" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.message || "Gagal memutuskan sesi");
      }
      toast.success(`Sesi ${sessionName} berhasil diputuskan`);
      fetchInstances();
    } catch (err: any) {
      toast.error(err?.message || "Gagal memutuskan sesi");
    } finally {
      setActionLoading((prev) => ({ ...prev, [sessionName]: false }));
      setSessionToLogout(null);
    }
  };

  const filtered = instances.filter((inst) => {
    const name = inst.name || inst.instanceName || "";
    const phone = inst.phone || "";
    return name.toLowerCase().includes(search.toLowerCase()) || phone.includes(search);
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Kelola Sesi WhatsApp Terpusat</h2>
          <p className="text-xs text-muted-foreground">
            Monitoring, scan QR pairing, dan kontrol koneksi WhatsApp seluruh klien platform
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={fetchInstances} variant="outline" size="sm" className="h-8 text-xs gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </Button>
        </div>
      </div>

      {/* Filter / Search Bar */}
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari sesi / nomor telepon..."
            className="w-full h-8 pl-8 pr-3 text-xs rounded-md border bg-background"
          />
        </div>
        <div className="flex gap-2 text-xs text-muted-foreground">
          <span>Total: <strong>{instances.length}</strong></span>
          <span>·</span>
          <span className="text-emerald-600">Online: <strong>{instances.filter(i => i.status === 'WORKING' || i.status === 'CONNECTED').length}</strong></span>
        </div>
      </div>

      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <Card key={i} className="p-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Skeleton className="h-10 w-10 rounded-xl" />
                <div className="space-y-1.5">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-3 w-48" />
                </div>
              </div>
              <Skeleton className="h-8 w-24" />
            </Card>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <Card className="p-12 text-center text-muted-foreground text-xs">
          Tidak ada sesi WhatsApp yang ditemukan.
        </Card>
      ) : (
        <div className="space-y-3">
          {filtered.map((inst) => {
            const sName = inst.name || inst.instanceName || "unknown";
            const isWorking = inst.status === "WORKING" || inst.status === "CONNECTED";
            const isLoading = !!actionLoading[sName];
            const rawPhone = inst.phone || (inst as any).me?.id || inst.dbStats?.phone || "";
            const cleanPhone = rawPhone.replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, "").replace(/^\+/, "");
            const profileName = inst.profileName || (inst as any).me?.pushName || inst.dbStats?.profileName || "";
            const tenantId = inst.tenantId || inst.dbStats?.tenantId;

            return (
              <div
                key={sName}
                className="flex flex-col sm:flex-row sm:items-center justify-between p-4 border rounded-xl bg-card hover:bg-accent/30 transition-colors gap-3"
              >
                <div className="flex items-center gap-3">
                  <div className="relative shrink-0">
                    <div className="h-10 w-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 flex items-center justify-center border border-indigo-200 dark:border-indigo-800">
                      <Smartphone className="h-5 w-5" />
                    </div>
                    <div
                      className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-background ${
                        isWorking ? "bg-emerald-500" : "bg-slate-400"
                      }`}
                    />
                  </div>

                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm">{sName}</span>
                      <Badge
                        variant="outline"
                        className={`text-[10px] ${
                          isWorking
                            ? "bg-emerald-50 text-emerald-700 border-emerald-300"
                            : "bg-slate-100 text-slate-700 border-slate-300"
                        }`}
                      >
                        {inst.status}
                      </Badge>
                      {tenantId && (
                        <span className="text-[10px] text-muted-foreground font-mono">
                          Tenant: {tenantId.slice(0, 8)}...
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground flex items-center gap-1.5 flex-wrap">
                      {cleanPhone ? (
                        <span className="font-mono text-foreground font-medium">+{cleanPhone}</span>
                      ) : (
                        <span>Belum ada nomor tertaut</span>
                      )}
                      {profileName && <span>· {profileName}</span>}
                    </p>
                    <div className="flex items-center gap-2.5 text-[11px] text-muted-foreground font-mono mt-1 flex-wrap">
                      <span>Pesan: {(inst.messagesCount ?? inst.dbStats?.messagesCount ?? 0).toLocaleString()}</span>
                      <span>•</span>
                      <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                        Token: {(inst.tokensUsed ?? inst.dbStats?.tokensUsed ?? 0).toLocaleString()} tk (~Rp {(inst.estimatedCostIdr ?? inst.dbStats?.estimatedCostIdr ?? 0).toLocaleString()})
                      </span>
                      {(inst.lastWebhookAt ?? inst.dbStats?.lastWebhookAt) && (
                        <>
                          <span>•</span>
                          <span className="font-sans inline-flex items-center gap-1">
                            <Activity className="h-3 w-3 text-emerald-600/80" />
                            {inst.lastWebhookEvent ?? inst.dbStats?.lastWebhookEvent ?? "event"} ·{" "}
                            {new Date(inst.lastWebhookAt ?? inst.dbStats?.lastWebhookAt).toLocaleTimeString("id-ID", {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {!isWorking && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleScanQR(sName)}
                      className="h-8 text-xs gap-1 border-indigo-300 text-indigo-700 hover:bg-indigo-50"
                    >
                      <QrCode className="h-3.5 w-3.5" /> Scan QR
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isLoading}
                    onClick={() => handleRestart(sName)}
                    className="h-8 text-xs gap-1"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} /> Restart
                  </Button>
                  {isWorking && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isLoading}
                      onClick={() => handleLogout(sName)}
                      className="h-8 text-xs gap-1 text-rose-600 hover:text-rose-700 hover:bg-rose-50 border-rose-200"
                    >
                      <LogOut className="h-3.5 w-3.5" /> Putuskan
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Dialog QR Code Modal & Status Terhubung */}
      <Dialog
        open={!!qrCodeData || !!connectedSession}
        onOpenChange={(open) => {
          if (!open) {
            setQrCodeData(null);
            setConnectedSession(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-[400px]">
          {connectedSession ? (
            <div className="flex flex-col items-center justify-center py-5 text-center space-y-4">
              <div className="h-16 w-16 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 flex items-center justify-center animate-in zoom-in-75 duration-300">
                <CheckCircle2 className="h-10 w-10 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div className="space-y-1.5">
                <DialogTitle className="text-lg font-bold text-foreground">WhatsApp Berhasil Terhubung!</DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground">
                  Nomor WhatsApp pada sesi <span className="font-semibold text-emerald-600 dark:text-emerald-400">"{connectedSession.id}"</span> telah aktif.
                </DialogDescription>
                {connectedSession.phone && (
                  <div className="pt-1">
                    <span className="text-xs font-mono font-medium text-foreground bg-muted py-1 px-3 rounded-full border">
                      +{connectedSession.phone} {connectedSession.name ? `(${connectedSession.name})` : ''}
                    </span>
                  </div>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground/80 max-w-xs">
                Sesi WhatsApp ini sekarang dalam status WORKING dan siap menerima serta membalas pesan.
              </p>
              <DialogFooter className="w-full sm:justify-center">
                <Button
                  onClick={() => {
                    setQrCodeData(null);
                    setConnectedSession(null);
                  }}
                  className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-medium"
                >
                  Selesai
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <Smartphone className="h-5 w-5 text-indigo-600" />
                  Scan QR Code WhatsApp
                </DialogTitle>
                <DialogDescription>
                  Sesi: <span className="font-semibold text-foreground">{qrCodeData?.id}</span>
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col items-center justify-center py-4">
                {qrCodeData && (
                  <div className="relative p-2 bg-white rounded-xl shadow-md border-2 border-indigo-500">
                    <img
                      src={qrCodeData.url}
                      alt="QR Code"
                      className="w-48 h-48 rounded-lg"
                    />
                  </div>
                )}
              </div>
              <p className="text-xs text-muted-foreground text-center">
                Buka WhatsApp &gt; Perangkat Tertaut, lalu scan QR code ini.
              </p>
              <DialogFooter className="flex-col sm:flex-col gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    setQrCodeData(null);
                    toast.info("Pemindaian ditutup. Notifikasi akan muncul saat nomor terhubung.");
                  }}
                  className="w-full text-xs"
                >
                  Tutup Sementara (Cek di Latar Belakang)
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!sessionToLogout}
        onOpenChange={(open) => !open && setSessionToLogout(null)}
        title="Putuskan Sesi WhatsApp"
        description={`Apakah Anda yakin ingin memutuskan koneksi sesi WhatsApp "${sessionToLogout}"? Akun WhatsApp pada sesi ini akan terputus dari bot.`}
        confirmLabel="Ya, Putuskan"
        onConfirm={confirmLogout}
      />
    </div>
  );
}
