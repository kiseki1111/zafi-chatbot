"use client";

import { useEffect, useRef, useState } from "react";
import motion from "./overview-motion.module.css";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuthStore } from "@/lib/auth-store";
import { useAppStore } from "@/lib/app-store";
import { extractWahaSessions, normalizeWahaStatus } from "@/lib/waha-session";
import { MOCK_TENANT } from "@/lib/mock-data";
import { cn } from "@/lib/utils";
import {
  Bot, Brain, MessageCircle, Phone, Smartphone,
  Settings, ArrowRight, CheckCircle2, XCircle,
  Loader2, RefreshCw, BookOpen, Zap, Activity, Sparkles, Users, HelpCircle,
} from "lucide-react";
import { GettingStartedChecklist, SetupChecklistData } from "@/components/dashboard/getting-started-checklist";

interface TenantData {
  name: string;
  agentName: string;
  agentTone: string;
  phone: string;
  category: string;
}

interface Metrics {
  knowledgeCount: number;
  totalChats: number;
  totalContacts?: number;
  botSuccessRate?: number;
}

interface WaSession {
  id: string;
  name: string;
  status: string;
}

export function OverviewPage() {
  const { user } = useAuthStore();
  const { setView } = useAppStore();

  const [tenant, setTenant] = useState<TenantData | null>(null);
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [sessions, setSessions] = useState<WaSession[] | null>(null);
  const [knowledgeCount, setKnowledgeCount] = useState<number | null>(null);
  const [setupChecklist, setSetupChecklist] = useState<SetupChecklistData | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [loadErrors, setLoadErrors] = useState<string[]>([]);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  useEffect(() => {
    loadAll();
  }, [user?.id, user?.tenantId]);

  async function loadAll() {
    setLoading(true);
    let loadedTenant: TenantData | null = null;
    let loadedMetrics: Metrics | null = null;
    let loadedSessions: WaSession[] | null = null;
    let loadedKbCount: number | null = null;
    let loadedChecklist: SetupChecklistData | undefined = undefined;
    const errors: string[] = [];

    try {
      // 1. Tenant dashboard
      const fetchId = user?.tenantId || (user?.id?.startsWith("u-") ? "demo" : user?.id) || "demo";
      const dashRes = await fetch(`/api/v1/tenant/${fetchId}/dashboard`);
      if (!dashRes.ok) throw new Error("Dashboard unavailable");
      const raw = await dashRes.json();
      const dash = raw?.data || raw;
      if (dash?.tenant) loadedTenant = dash.tenant;
      if (dash?.metrics && typeof dash.metrics.totalChats === "number") {
        loadedMetrics = dash.metrics;
      } else {
        errors.push("metrik dashboard");
      }
      if (dash?.setupChecklist) loadedChecklist = dash.setupChecklist;
    } catch { errors.push("data dashboard"); }

    try {
      // 2. WhatsApp sessions (terisolasi per tenant)
      const waQuery = user?.tenantId && user.role !== 'superadmin' ? `?tenantId=${user.tenantId}` : '';
      const waRes = await fetch(`/api/v1/waha/instances${waQuery}`);
      if (!waRes.ok) throw new Error("WhatsApp sessions unavailable");
      const waData = await waRes.json();
      const rawList = extractWahaSessions(waData);
      if (!rawList) throw new Error("Unexpected WhatsApp sessions response");
      const role = (user?.role || "").toLowerCase();
      const canSeeAssistant = role === "superadmin" || role === "manager" || role === "administrator";
      const list = rawList.filter((session) => {
        const instanceName = String(session.instanceName || session.name || "").trim().toLowerCase();
        return instanceName && (canSeeAssistant || !instanceName.startsWith("asisten-"));
      });
      loadedSessions = list.map((s: any) => ({
        id: String(s.instanceName || s.name),
        name: String(s.name || s.instanceName),
        status: normalizeWahaStatus(s.status),
      }));
    } catch { errors.push("status WhatsApp"); }

    try {
      // 3. Knowledge count (tenantId from auth)
      if (user?.tenantId) {
        const kbRes = await fetch(`/api/v1/knowledge?tenantId=${user.tenantId}`);
        if (!kbRes.ok) throw new Error("Knowledge count unavailable");
        const kb = await kbRes.json();
        const data = kb?.data?.data ?? kb?.data ?? kb;
        if (!Array.isArray(data)) throw new Error("Unexpected knowledge response");
        loadedKbCount = data.length;
      } else {
        errors.push("Knowledge Base");
      }
    } catch { errors.push("Knowledge Base"); }

    const isDemo =
      user?.id?.startsWith("u-") ||
      user?.email?.includes("demo") ||
      (process.env.NODE_ENV !== "production" && !user?.tenantId);

    setTenant(
      loadedTenant ||
        (isDemo
          ? MOCK_TENANT
          : {
              name: user?.name || "Toko Saya",
              agentName: "AI Assistant",
              agentTone: "Ramah",
              phone: "-",
              category: "General",
            }),
    );
    setMetrics(loadedMetrics);
    setSessions(loadedSessions);
    setKnowledgeCount(loadedKbCount);
    setSetupChecklist(loadedChecklist);
    setLoadErrors(errors);
    setLoading(false);
  }

  useEffect(() => {
    let mounted = true;
    let inFlight = false;
    let lastCheckedAt = 0;

    const refreshSessionStatuses = async () => {
      const current = sessionsRef.current;
      if (!mounted || inFlight || document.hidden || !current?.length) return;
      const now = Date.now();
      if (now - lastCheckedAt < 10_000) return;
      lastCheckedAt = now;
      inFlight = true;
      try {
        const updates = await Promise.all(
          current.map(async (session) => {
            try {
              const response = await fetch(
                `/api/v1/waha/instances/${encodeURIComponent(session.id)}/status?lightweight=1`,
              );
              if (!response.ok) return [session.id, "offline"] as const;
              const raw = await response.json();
              return [session.id, normalizeWahaStatus((raw?.data ?? raw)?.status)] as const;
            } catch {
              return [session.id, "offline"] as const;
            }
          }),
        );
        if (mounted) {
          const statusById = new Map(updates);
          setSessions((previous) =>
            previous?.map((session) => ({
              ...session,
              status: statusById.get(session.id) ?? "offline",
            })) ?? null,
          );
        }
      } finally {
        inFlight = false;
      }
    };

    void refreshSessionStatuses();
    const interval = window.setInterval(refreshSessionStatuses, 30_000);
    const onVisibilityChange = () => {
      if (!document.hidden) void refreshSessionStatuses();
    };
    window.addEventListener("focus", refreshSessionStatuses);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      mounted = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshSessionStatuses);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [user?.id, user?.tenantId, sessions?.length]);

  const activeSessions = (sessions ?? []).filter(s => s.status === "working");
  const totalSessions = sessions?.length ?? 0;

  if (loading) {
    return (
      <div className="space-y-5">
        {/* Banner Skeleton */}
        <div className="rounded-xl border p-5 bg-card flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Skeleton className="h-10 w-10 rounded-lg" />
            <div className="space-y-2">
              <Skeleton className="h-5 w-40" />
              <Skeleton className="h-3.5 w-64" />
            </div>
          </div>
          <Skeleton className="h-8 w-20 rounded-md" />
        </div>

        {/* 4 KPI Cards Skeleton */}
        <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <Card key={i} className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-8 w-8 rounded-lg" />
              </div>
              <Skeleton className="h-7 w-16" />
              <Skeleton className="h-3 w-28" />
            </Card>
          ))}
        </div>

        {/* Main Content Skeleton */}
        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-2 p-5 space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <div className="space-y-1.5">
                <Skeleton className="h-4 w-36" />
                <Skeleton className="h-3 w-48" />
              </div>
              <Skeleton className="h-8 w-24" />
            </div>
            <div className="space-y-3 pt-2">
              {[1, 2].map((i) => (
                <div key={i} className="p-4 rounded-xl border flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Skeleton className="h-10 w-10 rounded-xl" />
                    <div className="space-y-1.5">
                      <Skeleton className="h-4 w-28" />
                      <Skeleton className="h-3 w-20" />
                    </div>
                  </div>
                  <Skeleton className="h-8 w-24 rounded-md" />
                </div>
              ))}
            </div>
          </Card>

          <Card className="p-5 space-y-4">
            <div className="space-y-1.5 border-b pb-3">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-3 w-40" />
            </div>
            <div className="space-y-3 pt-2">
              {[1, 2, 3].map((i) => (
                <div key={i} className="p-3 rounded-lg border space-y-2">
                  <Skeleton className="h-3.5 w-32" />
                  <Skeleton className="h-3 w-full" />
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className={`${motion.welcome} rounded-xl border px-4 py-5 sm:px-6 sm:py-7`}>
        <div className={motion.sky} aria-hidden="true">
          <i /><i /><i />
        </div>
        <div className="relative flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="rounded-lg border border-emerald-200/30 bg-emerald-100/10 p-2.5 text-emerald-200 shrink-0">
              <Activity className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-bold tracking-tight text-white flex items-center gap-1.5">
                <span className="truncate">Halo, {user?.name?.split(" ")[0]}</span>
                <Sparkles aria-hidden="true" className="h-4 w-4 text-emerald-200 shrink-0" />
              </h1>
              <p className="text-xs text-emerald-100 truncate">
                {tenant?.name || "Dasbor Asisten AI"}
              </p>
            </div>
          </div>
          <Button
            onClick={loadAll}
            aria-label="Refresh dashboard"
            variant="outline"
            className="shrink-0 h-8 text-xs gap-1.5 px-2.5"
            size="sm"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
        </div>
      </div>

      {loadErrors.length > 0 && (
        <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>Beberapa data tidak berhasil dimuat: {loadErrors.join(", ")}. Angka terkait ditampilkan sebagai belum tersedia.</span>
            <Button onClick={loadAll} variant="outline" size="sm" className="shrink-0">
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Coba lagi
            </Button>
          </div>
        </div>
      )}

      {/* Getting Started Checklist */}
      <GettingStartedChecklist
        data={setupChecklist}
        onDismiss={() => setSetupChecklist(prev => prev ? { ...prev, checklistDismissed: true } : undefined)}
      />

      {/* Empty State Banner jika belum ada bot WA */}
      {sessions !== null && totalSessions === 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/90 dark:border-amber-900/50 dark:bg-amber-950/20 p-4 text-amber-900 dark:text-amber-200 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="rounded-lg bg-amber-100 dark:bg-amber-900/50 p-2 shrink-0 text-amber-700 dark:text-amber-300">
              <Smartphone className="h-5 w-5" />
            </div>
            <div>
              <p className="font-semibold text-sm">Nomor WhatsApp Belum Terhubung</p>
              <p className="text-xs text-amber-700/80 dark:text-amber-300/80 mt-0.5">
                Hubungkan nomor WhatsApp toko Anda agar AI dapat mulai melayani pesan pelanggan otomatis 24/7.
              </p>
            </div>
          </div>
          <Button
            onClick={() => setView("settings")}
            className="bg-amber-600 hover:bg-amber-700 text-white shrink-0 h-8 text-xs gap-1.5"
            size="sm"
          >
            Hubungkan WhatsApp Sekarang
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {/* KPI Cards */}
      <div className={`${motion.metrics} grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4`}>
        <Card className="group hover:-translate-y-1 hover:shadow-md hover:border-emerald-500/40 transition-all duration-200 ease-out cursor-default">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardDescription className="text-xs">Sesi WhatsApp Aktif</CardDescription>
              <div className="h-10 w-10 sm:h-8 sm:w-8 rounded-lg grid place-items-center bg-emerald-100 dark:bg-emerald-950/40 text-emerald-600 group-hover:scale-110 transition-transform duration-200 ease-out">
                <Phone className="h-5 w-5 sm:h-4 sm:w-4" />
              </div>
            </div>
            <CardTitle className="text-3xl sm:text-2xl font-bold tracking-tight mt-1">
              {sessions === null ? "—" : activeSessions.length}
              {sessions !== null && <span className="text-sm font-normal text-muted-foreground ml-1">/ {totalSessions}</span>}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <p className="text-xs text-muted-foreground">
              {sessions === null ? (
                <span className="text-muted-foreground">Status sesi tidak tersedia</span>
              ) : activeSessions.length > 0 ? (
                <span className="text-emerald-600 font-medium inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" /> Online
                </span>
              ) : (
                <span className="text-rose-500 font-medium inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-rose-500" /> Tidak ada sesi aktif
                </span>
              )}
            </p>
            <p className="text-[11px] text-muted-foreground/70 mt-0.5">bulan ini</p>
          </CardContent>
        </Card>

        <Card className="group hover:-translate-y-1 hover:shadow-md hover:border-teal-500/40 transition-all duration-200 ease-out cursor-default">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardDescription className="text-xs">Knowledge Base</CardDescription>
              <div className="h-10 w-10 sm:h-8 sm:w-8 rounded-lg grid place-items-center bg-teal-100 dark:bg-teal-950/40 text-teal-600 group-hover:scale-110 transition-transform duration-200 ease-out">
                <Brain className="h-5 w-5 sm:h-4 sm:w-4" />
              </div>
            </div>
            <CardTitle className="text-3xl sm:text-2xl font-bold tracking-tight mt-1">{knowledgeCount ?? "—"}</CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <p className="text-xs text-muted-foreground">{knowledgeCount === null ? "Data tidak tersedia" : "item tersimpan untuk AI"}</p>
            <p className="text-[11px] text-muted-foreground/70 mt-0.5">bulan ini</p>
          </CardContent>
        </Card>

        <Card className="group hover:-translate-y-1 hover:shadow-md hover:border-amber-500/40 transition-all duration-200 ease-out cursor-default">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardDescription className="text-xs">Total Pesan</CardDescription>
              <div className="h-10 w-10 sm:h-8 sm:w-8 rounded-lg grid place-items-center bg-amber-100 dark:bg-amber-950/40 text-amber-600 group-hover:scale-110 transition-transform duration-200 ease-out">
                <MessageCircle className="h-5 w-5 sm:h-4 sm:w-4" />
              </div>
            </div>
            <CardTitle className="text-3xl sm:text-2xl font-bold tracking-tight mt-1">
              {metrics?.totalChats != null ? metrics.totalChats : "—"}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <p className="text-xs text-muted-foreground">pesan masuk tercatat</p>
            <p className="text-[11px] text-muted-foreground/70 mt-0.5">bulan ini</p>
          </CardContent>
        </Card>

        <Card
          onClick={() => setView("crm")}
          className="group hover:-translate-y-1 hover:shadow-md hover:border-indigo-500/40 transition-all duration-200 ease-out cursor-pointer"
        >
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardDescription className="text-xs">Total Prospek</CardDescription>
              <div className="h-10 w-10 sm:h-8 sm:w-8 rounded-lg grid place-items-center bg-indigo-100 dark:bg-indigo-950/40 text-indigo-600 group-hover:scale-110 transition-transform duration-200 ease-out">
                <Users className="h-5 w-5 sm:h-4 sm:w-4" />
              </div>
            </div>
            <CardTitle className="text-3xl sm:text-2xl font-bold tracking-tight mt-1">
              {metrics?.totalContacts != null ? metrics.totalContacts : "—"}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <p className="text-xs text-muted-foreground">kontak prospek terdata</p>
            <p className="text-[11px] text-muted-foreground/70 mt-0.5">pipeline CRM aktif</p>
          </CardContent>
        </Card>
      </div>

      {/* Main content */}
      <div data-motion="group" className="grid gap-4 lg:grid-cols-3">
        {/* WhatsApp Sessions */}
        <Card className="lg:col-span-2">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-base">Sesi WhatsApp</CardTitle>
                <CardDescription>Status koneksi channel bot Anda</CardDescription>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="text-emerald-600 hover:text-emerald-700"
                onClick={() => setView("settings")}
              >
                Kelola <ArrowRight className="h-3.5 w-3.5 ml-1" />
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {sessions === null ? (
              <div className="flex flex-col items-center justify-center py-10 gap-3 text-center">
                <div className="h-12 w-12 rounded-full bg-muted grid place-items-center">
                  <Smartphone className="h-6 w-6 text-muted-foreground" />
                </div>
                <p className="text-sm text-muted-foreground">Status sesi WhatsApp belum dapat diverifikasi.</p>
              </div>
            ) : sessions.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 gap-3">
                <div className="h-12 w-12 rounded-full bg-muted grid place-items-center">
                  <Smartphone className="h-6 w-6 text-muted-foreground" />
                </div>
                <p className="text-sm text-muted-foreground text-center">
                  Belum ada sesi WhatsApp terdaftar.<br />
                  <button
                    onClick={() => setView("settings")}
                    className="text-emerald-600 hover:underline font-medium"
                  >
                    Tambah sesi sekarang →
                  </button>
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {sessions.map((s) => {
                  const isOnline = s.status === "working";
                  const isStarting = s.status === "starting";
                  return (
                    <div
                      key={s.id}
                      className="flex items-center justify-between rounded-lg border p-3 min-h-[56px]"
                    >
                      <div className="flex items-center gap-3">
                        <div className="relative">
                          <div className="h-9 w-9 rounded-lg bg-emerald-100 dark:bg-emerald-950/40 grid place-items-center">
                            <Smartphone className="h-4 w-4 text-emerald-600" />
                          </div>
                          <span
                            className={cn(
                              "absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-background",
                              isOnline ? "bg-emerald-500" : isStarting ? "bg-amber-500" : "bg-rose-400"
                            )}
                          />
                        </div>
                        <div>
                          <p className="text-sm font-medium">{s.name}</p>
                          <p className="text-xs text-muted-foreground capitalize">{s.status}</p>
                        </div>
                      </div>
                      <Badge
                        variant="outline"
                        className={cn(
                          "text-xs sm:text-[11px] px-2.5 py-0.5 sm:px-2 sm:py-0",
                          isOnline
                            ? "text-emerald-600 border-emerald-200 dark:border-emerald-800"
                            : isStarting
                            ? "text-amber-600 border-amber-200"
                            : "text-rose-500 border-rose-200"
                        )}
                      >
                        {isOnline ? "Online" : isStarting ? "Menghubungkan..." : "Offline"}
                      </Badge>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Right column */}
        <div className="space-y-4">
          {/* Profil Asisten */}
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-lg bg-emerald-100 dark:bg-emerald-950/40 grid place-items-center">
                  <Bot className="h-4 w-4 text-emerald-600" />
                </div>
                <CardTitle className="text-base">Profil Asisten</CardTitle>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {tenant ? (
                <>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted-foreground">Nama Bot</span>
                    <span className="font-medium">{tenant.agentName || "–"}</span>
                  </div>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted-foreground">Nama Toko</span>
                    <span className="font-medium truncate max-w-[140px]">{tenant.name || "–"}</span>
                  </div>
                  {tenant.phone && (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">No. Admin</span>
                      <span className="font-medium">{tenant.phone}</span>
                    </div>
                  )}
                  {tenant.agentTone && (
                    <div className="pt-2 border-t">
                      <p className="text-xs text-muted-foreground mb-1">Gaya Bahasa</p>
                      <p className="text-xs text-foreground leading-relaxed line-clamp-2">{tenant.agentTone}</p>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">Data belum tersedia.</p>
              )}
              <Button
                variant="outline"
                size="sm"
                className="w-full mt-2"
                onClick={() => setView("settings")}
              >
                <Settings className="h-3.5 w-3.5" />
                Edit Pengaturan
              </Button>
            </CardContent>
          </Card>

          {/* Quick Actions */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Aksi Cepat</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {/* Prominent "Mulai Chat" CTA for mobile */}
              <button
                onClick={() => setView("chatbot")}
                className="w-full flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white p-3 min-h-[56px] text-sm font-semibold transition-colors sm:hidden"
              >
                <MessageCircle className="h-5 w-5" />
                Mulai Chat
              </button>

              <button
                onClick={() => setView("chatbot")}
                className="w-full flex items-center justify-between rounded-lg border p-3 min-h-[56px] text-sm hover:bg-muted/50 transition-colors text-left"
              >
                <div className="flex items-center gap-2.5">
                  <div className="h-7 w-7 rounded-md bg-emerald-100 dark:bg-emerald-950/40 grid place-items-center">
                    <MessageCircle className="h-3.5 w-3.5 text-emerald-600" />
                  </div>
                  <span className="font-medium">Buka Bot WhatsApp</span>
                </div>
                <ArrowRight className="h-4 w-4 text-muted-foreground" />
              </button>

              <button
                onClick={() => setView("knowledge")}
                className="w-full flex items-center justify-between rounded-lg border p-3 min-h-[56px] text-sm hover:bg-muted/50 transition-colors text-left"
              >
                <div className="flex items-center gap-2.5">
                  <div className="h-7 w-7 rounded-md bg-teal-100 dark:bg-teal-950/40 grid place-items-center">
                    <BookOpen className="h-3.5 w-3.5 text-teal-600" />
                  </div>
                  <span className="font-medium">Tambah Knowledge</span>
                </div>
                <ArrowRight className="h-4 w-4 text-muted-foreground" />
              </button>

              <button
                onClick={() => setView("settings")}
                className="w-full flex items-center justify-between rounded-lg border p-3 min-h-[56px] text-sm hover:bg-muted/50 transition-colors text-left"
              >
                <div className="flex items-center gap-2.5">
                  <div className="h-7 w-7 rounded-md bg-amber-100 dark:bg-amber-950/40 grid place-items-center">
                    <Settings className="h-3.5 w-3.5 text-amber-600" />
                  </div>
                  <span className="font-medium">Pengaturan Asisten</span>
                </div>
                <ArrowRight className="h-4 w-4 text-muted-foreground" />
              </button>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Status ringkas bot */}
      <Card data-motion="panel">
        <CardContent className="py-4 px-5">
          <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 sm:gap-3">
            <div className="flex items-center gap-2 text-sm sm:text-sm">
              <Bot className="h-4 w-4 text-emerald-600" />
              <span className="font-medium">Status Sistem</span>
            </div>
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 sm:gap-4 sm:ml-auto text-sm sm:text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                {sessions === null ? (
                  <HelpCircle className="h-3.5 w-3.5 text-muted-foreground" />
                ) : activeSessions.length > 0 ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 text-rose-400" />
                )}
                WhatsApp {sessions === null ? "status tidak tersedia" : activeSessions.length > 0 ? "terhubung" : "terputus"}
              </span>
              <span className="flex items-center gap-1.5">
                {knowledgeCount === null ? (
                  <HelpCircle className="h-3.5 w-3.5 text-muted-foreground" />
                ) : knowledgeCount > 0 ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 text-amber-400" />
                )}
                Knowledge Base {knowledgeCount === null ? "status tidak tersedia" : knowledgeCount > 0 ? `${knowledgeCount} item` : "kosong"}
              </span>
              <span className="flex items-center gap-1.5">
                <Settings className="h-3.5 w-3.5" />
                AI Engine dikelola di Pengaturan
              </span>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
