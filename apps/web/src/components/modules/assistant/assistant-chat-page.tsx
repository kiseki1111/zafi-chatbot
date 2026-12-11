"use client";

import { useState, useRef, useEffect, useMemo } from "react";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Bot,
  Send,
  User,
  Terminal,
  RotateCcw,
  Search,
  ShieldCheck,
  ShieldAlert,
  RefreshCw,
  ChevronLeft,
  ArrowUpRight,
  FileText,
} from "lucide-react";
import { toast } from "sonner";
import { useAppStore } from "@/lib/app-store";
import { useAuthStore } from "@/lib/auth-store";

interface ToolCallTrace {
  name: string;
  params: Record<string, any>;
  result: any;
  status: "SUCCESS" | "ERROR";
}

interface ChatMessage {
  id: string;
  sender: "user" | "bot" | "admin" | "system";
  text: string;
  messageType?: string;
  mediaUrl?: string | null;
  timestamp: string;
  toolCall?: ToolCallTrace;
  toolCalls?: ToolCallTrace[];
}

interface WhitelistContact {
  id: string;
  phone: string;
  employeeName: string;
  nik: string;
  department: string;
  position: string;
  isRegisteredOnWa: boolean;
  enabled: boolean;
  isHrOrManager: boolean;
  lastActive: string;
  lastMessage?: string | null;
  lastMessageAt?: string | null;
}

type FilterKey = "all" | "active" | "blocked" | "hr";

const HR_MANAGER_PATTERN =
  /\b(hr|hrd|human\s*resource|manager|manajer|direktur|admin|administrator|owner|executive)\b/i;

// ponytail: mediaUrl datang dari pesan WhatsApp masuk (bisa dipalsukan via sender yang disusupi) --
// tolak javascript:/data: dkk sebelum dipakai sebagai href, cuma izinkan path relatif & http(s).
function isSafeMediaUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  if (url.startsWith("/")) return true;
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function getInitials(name: string): string {
  const parts = (name || "?").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function nowWib(isoOrDate?: string | number | Date): string {
  const d = isoOrDate ? new Date(isoOrDate) : new Date();
  return (
    d.toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
    }) + " WIB"
  );
}

function welcomeMessageFor(contact: WhitelistContact): ChatMessage {
  const roleLabel = contact.isHrOrManager ? "HR / Manager" : "Karyawan";
  return {
    id: `welcome-${contact.phone}`,
    sender: "bot",
    text: `Halo ${contact.employeeName}! Saya Asisten AI Internal perusahaan Anda (${roleLabel}). Silakan tanyakan data cuti, presensi, atau slip gaji langsung dari sistem HRIS.`,
    timestamp: nowWib(),
  };
}

export function AssistantChatPage() {
  const { setView } = useAppStore();
  const { user } = useAuthStore();

  const [whitelist, setWhitelist] = useState<WhitelistContact[]>([]);
  const [isLoadingWhitelist, setIsLoadingWhitelist] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);

  const [assistantSession, setAssistantSession] = useState<{
    name: string;
    status: string;
  } | null>(null);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [activePhone, setActivePhone] = useState<string>("");
  const [mobileShowList, setMobileShowList] = useState(true);

  const [messagesByPhone, setMessagesByPhone] = useState<Record<string, ChatMessage[]>>({});
  const [allowSend, setAllowSend] = useState(false);
  const [input, setInput] = useState("");
  const [isTyping, setIsTyping] = useState(false);
  const [inspectorData, setInspectorData] = useState<ToolCallTrace | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const activePhoneRef = useRef<string>("");
  activePhoneRef.current = activePhone;
  const newMessageIdsRef = useRef<Set<string>>(new Set());

  const loadWhitelist = async (silent = false) => {
    if (!silent) setIsLoadingWhitelist(true);
    try {
      const res = await fetch("/api/v1/hris/whitelist");
      if (!res.ok) throw new Error("Gagal memuat whitelist");
      const json = await res.json();
      const payload = json?.data ?? json;
      const rawItems: any[] = Array.isArray(payload?.items)
        ? payload.items
        : Array.isArray(payload)
          ? payload
          : [];

      const items: WhitelistContact[] = rawItems.map((item) => ({
        id: item.id,
        phone: item.phone,
        employeeName: item.employeeName || item.name || "Karyawan",
        nik: item.nik || "-",
        department: item.department || "Operasional",
        position: item.position || "Staf",
        isRegisteredOnWa: Boolean(item.isRegisteredOnWa ?? true),
        enabled: Boolean(item.enabled ?? true),
        isHrOrManager:
          typeof item.isHrOrManager === "boolean"
            ? item.isHrOrManager
            : HR_MANAGER_PATTERN.test(item.position || "") ||
              HR_MANAGER_PATTERN.test(item.department || ""),
        lastActive: item.lastActive || "Terverifikasi Sistem",
        lastMessage: item.lastMessage ?? null,
        lastMessageAt: item.lastMessageAt ?? null,
      }));

      setWhitelist((prev) => {
        if (
          prev.length === items.length &&
          prev.every(
            (p, idx) =>
              p.id === items[idx].id &&
              p.enabled === items[idx].enabled &&
              p.lastMessage === items[idx].lastMessage &&
              p.lastMessageAt === items[idx].lastMessageAt
          )
        ) {
          return prev;
        }
        return items;
      });
      setActivePhone((prev) => {
        if (prev && items.some((i) => i.phone === prev)) return prev;
        const firstActive = items.find((i) => i.enabled) || items[0];
        return firstActive?.phone || "";
      });
    } catch {
      // ignore initial/background load error
    } finally {
      if (!silent) setIsLoadingWhitelist(false);
    }
  };

  const fetchMessages = async (phone: string) => {
    if (!phone) return;
    try {
      const res = await fetch(
        `/api/v1/hris/assistant/messages?phone=${encodeURIComponent(phone)}&take=50`
      );
      if (!res.ok) return;
      const json = await res.json();
      const rows: any[] = Array.isArray(json?.data)
        ? json.data
        : Array.isArray(json)
          ? json
          : [];
      if (rows.length === 0) return;

      const mapped: ChatMessage[] = rows.map((r) => {
        const tcs: ToolCallTrace[] = Array.isArray(r.toolCalls) ? r.toolCalls : [];
        return {
          id: r.id,
          sender: r.sender || "bot",
          text: r.content || "",
          messageType: r.messageType || "text",
          mediaUrl: r.mediaUrl ?? null,
          timestamp: nowWib(r.createdAt),
          toolCall: tcs[0],
          toolCalls: tcs,
        };
      });

      setMessagesByPhone((prev) => {
        const current = prev[phone] || [];
        if (
          current.length === mapped.length &&
          current[current.length - 1]?.id === mapped[mapped.length - 1]?.id
        ) {
          return prev;
        }
        if (current.length > 0) {
          const seen = new Set(current.map((m) => m.id));
          for (const m of mapped) {
            if (!seen.has(m.id)) newMessageIdsRef.current.add(m.id);
          }
        }
        return { ...prev, [phone]: mapped };
      });
    } catch {
      // ignore background fetch error
    }
  };

  const assistantSessionNameRef = useRef<string | null>(null);
  assistantSessionNameRef.current = assistantSession?.name ?? null;

  const sessionCheckRef = useRef({
    inFlight: false,
    stopped: false,
    consecutiveErrors: 0,
    lastCheckedAt: 0,
  });

  const markAssistantOffline = () => {
    setAssistantSession((prev) =>
      prev ? { ...prev, status: "offline" } : null,
    );
  };

  const loadAssistantSession = async (force = false) => {
    const state = sessionCheckRef.current;
    if (state.stopped || state.inFlight) return;
    if (!force && typeof document !== "undefined" && document.hidden) return;
    const now = Date.now();
    if (!force && now - state.lastCheckedAt < 10_000) return;

    state.inFlight = true;
    state.lastCheckedAt = now;
    const knownSessionName = assistantSessionNameRef.current;
    try {
      if (!force && knownSessionName) {
        const res = await fetch(
          `/api/v1/waha/instances/${encodeURIComponent(knownSessionName)}/status?lightweight=1`,
        );
        if (res.status === 401 || res.status === 403) {
          state.stopped = true;
          markAssistantOffline();
          return;
        }
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const raw = await res.json();
        state.consecutiveErrors = 0;
        const payload = raw?.data ?? raw;
        const isWorking =
          String(payload?.status || "").toUpperCase() === "WORKING";
        setAssistantSession({
          name: payload?.name || knownSessionName,
          status: isWorking ? "working" : "offline",
        });
        return;
      }

      const tenantQuery = user?.tenantId ? `?tenantId=${user.tenantId}` : "";
      const res = await fetch(`/api/v1/waha/instances${tenantQuery}`);
      if (res.status === 401 || res.status === 403) {
        state.stopped = true;
        markAssistantOffline();
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = await res.json();
      state.consecutiveErrors = 0;
      const list: any[] = Array.isArray(json?.data)
        ? json.data
        : Array.isArray(json)
          ? json
          : [];
      const found = list.find((s) =>
        String(s?.instanceName || s?.name || "")
          .toLowerCase()
          .startsWith("asisten-"),
      );
      if (found) {
        const isWorking =
          String(found.status || "").toUpperCase() === "WORKING";
        setAssistantSession({
          name: found.instanceName || found.name,
          status: isWorking ? "working" : "offline",
        });
      } else {
        markAssistantOffline();
      }
    } catch {
      state.consecutiveErrors += 1;
      markAssistantOffline();
    } finally {
      state.inFlight = false;
    }
  };

  useEffect(() => {
    sessionCheckRef.current = {
      inFlight: false,
      stopped: false,
      consecutiveErrors: 0,
      lastCheckedAt: 0,
    };
    loadWhitelist();
    loadAssistantSession(true);

    const onVisibility = () => {
      if (
        typeof document !== "undefined" &&
        !document.hidden &&
        !sessionCheckRef.current.stopped
      ) {
        sessionCheckRef.current.consecutiveErrors = 0;
        loadAssistantSession(false);
      }
    };
    const interval = setInterval(() => {
      if (sessionCheckRef.current.consecutiveErrors >= 5) return;
      loadAssistantSession(false);
    }, 30_000);

    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [user?.tenantId]);

  // 1. Muat riwayat percakapan nyata dari database saat berpindah kontak whitelist
  useEffect(() => {
    if (activePhone) {
      fetchMessages(activePhone);
    }
  }, [activePhone]);

  // 2. SSE Live Stream murni (push instan seperti webhook, tanpa polling interval) + catch-up saat reconnect/focus
  useEffect(() => {
    let eventSource: EventSource | null = null;
    let hasConnectedOnce = false;

    const syncLatest = () => {
      loadWhitelist(true);
      if (!sessionCheckRef.current.stopped) {
        sessionCheckRef.current.consecutiveErrors = 0;
        loadAssistantSession(false);
      }
      if (activePhoneRef.current) {
        fetchMessages(activePhoneRef.current);
      }
    };

    try {
      eventSource = new EventSource("/api/v1/hris/assistant/stream");
      eventSource.onopen = () => {
        if (hasConnectedOnce) {
          syncLatest();
        }
        hasConnectedOnce = true;
      };
      eventSource.onmessage = (event) => {
        try {
          const rawPayload = JSON.parse(event.data);
          const payload = rawPayload?.type ? rawPayload : rawPayload?.data;
          if (!payload || payload.type === "ping") return;
          const targetPhone = payload?.data?.phone;
          if (!targetPhone) return;

          if (payload?.type === "reset") {
            setMessagesByPhone((prev) => {
              const next = { ...prev };
              delete next[targetPhone];
              return next;
            });
            return;
          }

          if (payload?.type === "typing") {
            if (targetPhone === activePhoneRef.current) {
              setIsTyping(Boolean(payload?.data?.isTyping));
            }
            return;
          }

          if (payload?.type === "message" && payload?.data?.message) {
            const raw = payload.data.message;
            const tcs: ToolCallTrace[] = Array.isArray(raw.toolCalls) ? raw.toolCalls : [];
            const liveMsg: ChatMessage = {
              id: raw.id,
              sender: raw.sender || "bot",
              text: raw.content || "",
              messageType: raw.messageType || "text",
              mediaUrl: raw.mediaUrl ?? null,
              timestamp: nowWib(raw.createdAt),
              toolCall: tcs[0],
              toolCalls: tcs,
            };

            newMessageIdsRef.current.add(liveMsg.id);
            setMessagesByPhone((prev) => {
              const existing = prev[targetPhone] || [];
              if (existing.some((m) => m.id === liveMsg.id)) return prev;
              // Replace optimistic user message if same text & recent
              const filtered =
                liveMsg.sender === "user"
                  ? existing.filter(
                      (m) => !(m.id.startsWith("u-temp-") && m.text === liveMsg.text)
                    )
                  : existing;
              return {
                ...prev,
                [targetPhone]: [...filtered, liveMsg],
              };
            });

            setWhitelist((prev) =>
              prev.map((w) =>
                w.phone === targetPhone
                  ? {
                      ...w,
                      lastMessage: liveMsg.text,
                      lastMessageAt: raw.createdAt || new Date().toISOString(),
                      lastActive: nowWib(raw.createdAt),
                    }
                  : w
              )
            );
          }
        } catch {
          // ignore malformed SSE event
        }
      };
    } catch {
      // ignore EventSource init error
    }

    window.addEventListener("focus", syncLatest);

    return () => {
      window.removeEventListener("focus", syncLatest);
      if (eventSource) eventSource.close();
    };
  }, [user?.tenantId]);

  const activeContact = useMemo(
    () => whitelist.find((w) => w.phone === activePhone) || null,
    [whitelist, activePhone]
  );

  const activeMessages = useMemo(() => {
    if (!activeContact) return [];
    const existing = messagesByPhone[activeContact.phone];
    if (existing && existing.length > 0) return existing;
    return [welcomeMessageFor(activeContact)];
  }, [activeContact, messagesByPhone]);

  useEffect(() => {
    scrollRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeMessages, isTyping]);

  const activeCount = useMemo(
    () => whitelist.filter((w) => w.enabled).length,
    [whitelist]
  );
  const blockedCount = whitelist.length - activeCount;
  const hrCount = useMemo(
    () => whitelist.filter((w) => w.isHrOrManager).length,
    [whitelist]
  );

  const filteredContacts = useMemo(() => {
    return whitelist.filter((c) => {
      if (filter === "active" && !c.enabled) return false;
      if (filter === "blocked" && c.enabled) return false;
      if (filter === "hr" && !c.isHrOrManager) return false;

      if (!search.trim()) return true;
      const q = search.toLowerCase();
      return (
        c.employeeName.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.nik.toLowerCase().includes(q) ||
        c.department.toLowerCase().includes(q) ||
        c.position.toLowerCase().includes(q)
      );
    });
  }, [whitelist, filter, search]);

  const handleSyncFromHris = async () => {
    setIsSyncing(true);
    try {
      const res = await fetch("/api/v1/hris/whitelist/sync", { method: "POST" });
      const json = await res.json();
      const payload = json?.data ?? json;
      if (Array.isArray(payload?.items) && payload.items.length > 0) {
        await loadWhitelist();
        toast.success(`${payload.syncedCount ?? payload.items.length} kontak whitelist disinkronkan dari HRIS`);
      } else {
        toast.error("Tidak ada data karyawan dengan nomor WhatsApp dari HRIS.");
      }
    } catch {
      toast.error("Gagal menyinkronkan whitelist dari HRIS.");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleResetConversation = async () => {
    if (!activeContact) return;
    setMessagesByPhone((prev) => ({
      ...prev,
      [activeContact.phone]: [welcomeMessageFor(activeContact)],
    }));
    setInspectorData(null);

    try {
      await fetch("/api/v1/hris/assistant/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: activeContact.phone, text: "/reset" }),
      });
    } catch {
      // ignore reset API error
    }
    toast.success(`Sesi percakapan ${activeContact.employeeName} direset`);
  };

  const handleSend = async (customText?: string) => {
    const q = (customText ?? input).trim();
    if (!q || isTyping || !activeContact || !allowSend) return;

    const targetPhone = activeContact.phone;
    const baseMessages = messagesByPhone[targetPhone]?.length
      ? messagesByPhone[targetPhone]
      : [welcomeMessageFor(activeContact)];

    setIsTyping(true);

    try {
      const res = await fetch("/api/v1/hris/assistant/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: targetPhone, text: q }),
      });

      const json = await res.json().catch(() => ({}));
      const data = json?.data ?? json;

      if (data?.sentViaWaha === true && data?.statusPersisted === false) {
        if (!customText && activePhoneRef.current === targetPhone) {
          setInput("");
        }
        toast.warning(
          data?.message ||
            "Pesan sudah terkirim ke WhatsApp, tetapi gagal menyimpan riwayat ke database. Jangan kirim ulang agar tidak duplikat.",
        );
        return;
      }

      if (
        !res.ok ||
        data?.sent === false ||
        data?.devGuarded ||
        data?.statusPersisted === false ||
        !data?.id
      ) {
        throw new Error(data?.message || "Gagal mengirim pesan ke WhatsApp");
      }

      if (!customText && activePhoneRef.current === targetPhone) {
        setInput("");
      }

      const sentMsg: ChatMessage = {
        id: data.id,
        sender: "admin",
        text: data?.content || q,
        messageType: "text",
        timestamp: nowWib(),
      };

      newMessageIdsRef.current.add(sentMsg.id);
      setMessagesByPhone((prev) => {
        const list = prev[targetPhone] || baseMessages;
        if (list.some((m) => m.id === sentMsg.id)) return prev;
        return { ...prev, [targetPhone]: [...list, sentMsg] };
      });
    } catch (err: any) {
      toast.error(err?.message || "Gagal mengirim pesan ke WhatsApp");
    } finally {
      setIsTyping(false);
    }
  };

  return (
    <div className="flex flex-col flex-1 h-[calc(100dvh-7.5rem)] min-h-0 gap-2">
      {/* ===== Top Status & Whitelist Summary Bar (Patokan: Bot WhatsApp) ===== */}
      <div data-motion="toolbar" className="flex items-center justify-between gap-2 px-3 py-1.5 bg-card border rounded-xl shadow-2xs shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="h-6 w-6 rounded-md bg-emerald-600 text-white grid place-items-center shrink-0">
            <Bot className="h-3.5 w-3.5" />
          </div>
          <div className="flex items-center gap-2 px-2.5 py-1 bg-muted/60 border rounded-lg text-xs">
            <span
              className={cn(
                "h-2 w-2 rounded-full",
                assistantSession?.status === "working"
                  ? "bg-emerald-500"
                  : "bg-rose-500"
              )}
            />
            <span className="text-xs font-semibold text-foreground truncate">
              {assistantSession?.name || "Asisten Internal HRIS"}
            </span>
          </div>
          {assistantSession?.status === "working" ? (
            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-full">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
              Online
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 px-2 py-0.5 rounded-full">
              <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
              Offline
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span
            data-testid="whitelist-count-summary"
            className="text-[11px] text-muted-foreground pr-1"
          >
            <strong className="text-foreground">{activeCount}</strong> aktif ·{" "}
            <strong className="text-foreground">{whitelist.length}</strong> whitelist
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setView("wa_whitelist")}
            className="h-7 px-2.5 text-[11px] gap-1"
          >
            <ShieldCheck className="h-3 w-3 text-emerald-600" />
            <span>Kelola Whitelist</span>
            <ArrowUpRight className="h-3 w-3 text-muted-foreground" />
          </Button>
        </div>
      </div>

      {/* ===== Main 2-Column Layout (Patokan: Bot WhatsApp) ===== */}
      <div data-motion="group" className="flex-1 flex gap-3 min-h-0">
        {/* ----- Left: Whitelist Contact List ----- */}
        <Card
          className={cn(
            "w-full md:w-72 shrink-0 flex flex-col min-h-0 overflow-hidden",
            mobileShowList || !activeContact ? "flex" : "hidden md:flex"
          )}
        >
          <div className="p-2.5 space-y-2 border-b">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari nama, NIK, atau nomor…"
                className="pl-8 h-8 text-xs"
              />
            </div>

            <div className="flex gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
              {(
                [
                  { key: "all", label: `Semua (${whitelist.length})` },
                  { key: "active", label: `Aktif (${activeCount})` },
                  { key: "blocked", label: `Diblokir (${blockedCount})` },
                  { key: "hr", label: `HR/Mgr (${hrCount})` },
                ] as const
              ).map((f) => (
                <button
                  key={f.key}
                  onClick={() => setFilter(f.key)}
                  className={cn(
                    "shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium border transition-colors cursor-pointer",
                    filter === f.key
                      ? "bg-emerald-600 text-white border-emerald-600"
                      : "bg-muted/50 text-muted-foreground border-transparent hover:bg-muted"
                  )}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <ScrollArea className="flex-1 min-h-0">
            <div className="p-2 space-y-1">
              {isLoadingWhitelist ? (
                <div className="p-6 text-center text-xs text-muted-foreground">
                  Memuat kontak whitelist...
                </div>
              ) : filteredContacts.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center p-6 space-y-2.5">
                  <div className="h-10 w-10 rounded-xl bg-muted/80 grid place-items-center text-muted-foreground">
                    <ShieldCheck className="h-5 w-5" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-foreground">
                      {whitelist.length === 0
                        ? "Whitelist Masih Kosong"
                        : "Kontak Tidak Ditemukan"}
                    </p>
                    <p className="text-[11px] text-muted-foreground leading-relaxed max-w-[200px]">
                      {whitelist.length === 0
                        ? "Sinkronkan data karyawan dari HRIS atau tambah nomor di Whitelist Nomor WA."
                        : "Coba ubah filter atau kata kunci pencarian."}
                    </p>
                  </div>
                  {whitelist.length === 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={handleSyncFromHris}
                      disabled={isSyncing}
                      className="text-xs gap-1.5"
                    >
                      <RefreshCw className={cn("h-3 w-3", isSyncing && "animate-spin")} />
                      Sinkron Dari HRIS
                    </Button>
                  )}
                </div>
              ) : (
                filteredContacts.map((c) => {
                  const isActive = c.phone === activePhone;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setActivePhone(c.phone);
                        setMobileShowList(false);
                      }}
                      className={cn(
                        "w-full text-left flex items-center gap-2.5 p-2 rounded-lg transition-colors cursor-pointer",
                        isActive
                          ? "bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900"
                          : "hover:bg-muted/60 border border-transparent"
                      )}
                    >
                      <div className="relative shrink-0">
                        <Avatar className="h-9 w-9 text-xs">
                          <AvatarFallback
                            className={cn(
                              c.enabled
                                ? "bg-emerald-600/15 text-emerald-700 dark:text-emerald-300"
                                : "bg-muted text-muted-foreground"
                            )}
                          >
                            {getInitials(c.employeeName)}
                          </AvatarFallback>
                        </Avatar>
                        <span
                          className={cn(
                            "absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-card",
                            c.enabled ? "bg-emerald-500" : "bg-rose-500"
                          )}
                          title={c.enabled ? "Whitelist Aktif" : "Diblokir"}
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1">
                          <p className="text-xs font-semibold text-foreground truncate">
                            {c.employeeName}
                          </p>
                          <Badge
                            variant={c.isHrOrManager ? "default" : "secondary"}
                            className="text-[9px] px-1.5 py-0 shrink-0"
                          >
                            {c.isHrOrManager ? "HR/Mgr" : "Staff"}
                          </Badge>
                        </div>
                        <p className="text-[11px] text-muted-foreground font-mono truncate">
                          +{c.phone}
                        </p>
                        <p className="text-[10px] text-muted-foreground truncate">
                          {c.lastMessage ? c.lastMessage : `${c.position} • ${c.department}`}
                        </p>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </ScrollArea>
        </Card>

        {/* ----- Middle: Conversation ----- */}
        <Card
          className={cn(
            "flex-1 flex flex-col min-w-0 overflow-hidden",
            !mobileShowList && activeContact ? "flex" : "hidden md:flex"
          )}
        >
          {!activeContact ? (
            <div className="flex-1 grid place-items-center p-6 bg-muted/20">
              <div className="text-center max-w-sm space-y-3">
                <div className="h-14 w-14 rounded-2xl bg-emerald-500/10 text-emerald-600 grid place-items-center mx-auto">
                  <Bot className="h-7 w-7" />
                </div>
                <h3 className="font-semibold text-base">Pilih Kontak Whitelist</h3>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Chat Asisten hanya melayani nomor yang terdaftar dan aktif di Whitelist Nomor WA.
                  Pilih kontak di sebelah kiri atau sinkronkan data karyawan HRIS.
                </p>
                <div className="flex items-center justify-center gap-2 pt-1">
                  <Button
                    size="sm"
                    onClick={handleSyncFromHris}
                    disabled={isSyncing}
                    className="text-xs gap-1.5"
                  >
                    <RefreshCw className={cn("h-3.5 w-3.5", isSyncing && "animate-spin")} />
                    Sinkron Dari HRIS
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setView("wa_whitelist")}
                    className="text-xs"
                  >
                    Buka Whitelist
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Conversation Header */}
              <div className="px-3.5 py-2.5 border-b border-border/60 flex items-center justify-between gap-2 bg-muted/30 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="md:hidden h-8 w-8 shrink-0 -ml-1"
                    onClick={() => setMobileShowList(true)}
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <Avatar className="h-8 w-8 shrink-0 text-xs">
                    <AvatarFallback className="bg-emerald-600/15 text-emerald-700 dark:text-emerald-300">
                      {getInitials(activeContact.employeeName)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="font-semibold text-xs text-foreground truncate">
                        {activeContact.employeeName}
                      </p>
                      <Badge
                        variant={activeContact.isHrOrManager ? "default" : "secondary"}
                        className="text-[9px] px-1.5 py-0"
                      >
                        {activeContact.isHrOrManager ? "HR / Manager" : "Staff"}
                      </Badge>
                    </div>
                    <p className="text-[10px] text-muted-foreground font-mono truncate">
                      +{activeContact.phone} • {activeContact.nik} • {activeContact.position}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <Badge
                    variant={activeContact.enabled ? "secondary" : "destructive"}
                    className={cn(
                      "text-[10px] gap-1",
                      activeContact.enabled &&
                        "bg-emerald-500/10 text-emerald-600 border-emerald-500/20"
                    )}
                  >
                    {activeContact.enabled ? (
                      <>
                        <ShieldCheck className="h-3 w-3" /> Whitelist Aktif
                      </>
                    ) : (
                      <>
                        <ShieldAlert className="h-3 w-3" /> Diblokir
                      </>
                    )}
                  </Badge>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 text-muted-foreground"
                    onClick={handleResetConversation}
                    title="Reset Percakapan"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>

              {!activeContact.enabled && (
                <div className="px-3.5 py-2 bg-rose-500/10 border-b border-rose-500/20 text-[11px] text-rose-600 dark:text-rose-400 flex items-center justify-between gap-2">
                  <span>
                    Nomor ini sedang dinonaktifkan di Whitelist Nomor WA — Asisten akan menolak permintaan.
                  </span>
                  <button
                    type="button"
                    onClick={() => setView("wa_whitelist")}
                    className="underline font-semibold shrink-0 cursor-pointer"
                  >
                    Aktifkan
                  </button>
                </div>
              )}

              {/* Message Stream (Patokan Chatbot CS: Masuk di kiri, Balasan Bot/Admin di kanan) */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3.5">
                {activeMessages.map((m) => {
                  const isOutgoing = m.sender === "bot" || m.sender === "admin";
                  const shouldAnimate = newMessageIdsRef.current.has(m.id);
                  return (
                    <div
                      key={m.id}
                      className={cn(
                        "flex gap-2.5 max-w-[85%]",
                        isOutgoing
                          ? "ml-auto flex-row-reverse origin-bottom-right"
                          : m.sender === "system"
                            ? "mx-auto max-w-[95%] origin-center"
                            : "mr-auto origin-bottom-left",
                        shouldAnimate && "animate-chat-msg-in"
                      )}
                    >
                      {m.sender !== "system" && (
                        <Avatar className="h-7 w-7 shrink-0 text-[10px]">
                          <AvatarFallback
                            className={
                              isOutgoing
                                ? "bg-emerald-600 text-white"
                                : "bg-muted text-foreground"
                            }
                          >
                            {isOutgoing ? (
                              <Bot className="h-3.5 w-3.5" />
                            ) : (
                              <User className="h-3.5 w-3.5" />
                            )}
                          </AvatarFallback>
                        </Avatar>
                      )}

                      <div className="space-y-1.5">
                        <div
                          className={cn(
                            "p-3 rounded-2xl text-xs leading-relaxed whitespace-pre-wrap",
                            isOutgoing
                              ? "bg-emerald-600 text-white rounded-tr-xs"
                              : m.sender === "system"
                                ? "bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-center"
                                : "bg-muted/70 text-foreground border border-border/60 rounded-tl-xs"
                          )}
                        >
                          {isSafeMediaUrl(m.mediaUrl) && m.messageType === "image" && (
                            <a
                              href={m.mediaUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="block mb-2 overflow-hidden rounded-lg border border-black/10"
                            >
                              <img
                                src={m.mediaUrl}
                                alt="Lampiran WhatsApp"
                                className="max-h-56 w-auto object-cover rounded-lg"
                              />
                            </a>
                          )}
                          {isSafeMediaUrl(m.mediaUrl) && m.messageType !== "image" && (
                            <a
                              href={m.mediaUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 underline font-medium mb-1.5"
                            >
                              <FileText className="h-3.5 w-3.5 shrink-0" />
                              Lihat Lampiran ({m.messageType || "file"})
                            </a>
                          )}
                          <p>{m.text}</p>
                        </div>

                        {m.toolCalls && m.toolCalls.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 justify-end">
                            {m.toolCalls.map((tc, idx) => (
                              <button
                                key={`${m.id}-tc-${idx}`}
                                onClick={() => setInspectorData(tc)}
                                className="flex items-center gap-1.5 text-[10px] text-muted-foreground hover:text-foreground bg-muted/40 hover:bg-muted border border-border/60 px-2 py-0.5 rounded cursor-pointer transition-colors"
                              >
                                <Terminal className="h-3 w-3 text-emerald-600" />
                                <span>Tool:</span>
                                <code className="font-mono font-semibold text-foreground">
                                  {tc.name}
                                </code>
                                <Badge
                                  variant={tc.status === "SUCCESS" ? "secondary" : "destructive"}
                                  className="text-[9px] px-1 py-0"
                                >
                                  {tc.status}
                                </Badge>
                              </button>
                            ))}
                          </div>
                        )}

                        <p
                          className={cn(
                            "text-[9px] text-muted-foreground px-1",
                            isOutgoing && "text-right"
                          )}
                        >
                          {m.sender === "admin"
                            ? `Admin · ${m.timestamp}`
                            : m.sender === "bot"
                              ? `Bot AI · ${m.timestamp}`
                              : m.timestamp}
                        </p>
                      </div>
                    </div>
                  );
                })}

                {isTyping && (
                  <div className="flex gap-2.5 max-w-[80%] ml-auto flex-row-reverse origin-bottom-right animate-chat-msg-in">
                    <Avatar className="h-7 w-7 shrink-0 text-[10px]">
                      <AvatarFallback className="bg-emerald-600 text-white">
                        <Bot className="h-3.5 w-3.5 animate-pulse" />
                      </AvatarFallback>
                    </Avatar>
                    <div className="bg-emerald-600/15 p-3 rounded-2xl rounded-tr-xs text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-ping mr-1" />
                      Mengirim pesan ke WhatsApp...
                    </div>
                  </div>
                )}
                <div ref={scrollRef} />
              </div>

              {/* Toggle Kirim Pesan ON/OFF & Composer */}
              <div className="px-3.5 py-2 bg-muted/20 border-t border-border/50 flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <Switch
                    id="assistant-allow-send"
                    checked={allowSend}
                    onCheckedChange={setAllowSend}
                  />
                  <label
                    htmlFor="assistant-allow-send"
                    className="text-xs font-medium text-foreground cursor-pointer select-none"
                  >
                    Kirim Pesan ke WhatsApp
                  </label>
                </div>
                <span className="text-[11px] text-muted-foreground">
                  {allowSend ? "Aktif (Balas manual ke WA)" : "OFF (Mode Pantau Real-Time)"}
                </span>
              </div>

              {allowSend && (
                <div className="p-3 border-t border-border/60 bg-background flex items-center gap-2">
                  <Input
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleSend()}
                    placeholder={`Kirim pesan WA ke ${activeContact.employeeName} (+${activeContact.phone})...`}
                    className="text-xs flex-1"
                  />
                  <Button
                    size="sm"
                    onClick={() => handleSend()}
                    disabled={!input.trim() || isTyping}
                    className="gap-1.5 px-3"
                  >
                    <Send className="h-3.5 w-3.5" />
                  </Button>
                </div>
              )}
            </>
          )}
        </Card>
      </div>

      {/* ponytail: Opsi 2 — detail tool call dibuka on-demand lewat dialog saat chip Tool diklik */}
      <Dialog
        open={Boolean(inspectorData)}
        onOpenChange={(open) => {
          if (!open) setInspectorData(null);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm">
              <Terminal className="h-4 w-4 text-emerald-600" />
              Detail Pemanggilan Tool
            </DialogTitle>
          </DialogHeader>
          {inspectorData && (
            <div className="space-y-3 text-xs">
              <div className="p-2.5 rounded bg-muted/50 border border-border/60 flex items-center justify-between gap-2">
                <div>
                  <span className="text-muted-foreground text-[10px]">Fungsi Yang Dijalankan:</span>
                  <p className="font-mono font-bold text-foreground">{inspectorData.name}</p>
                </div>
                <Badge
                  variant={inspectorData.status === "SUCCESS" ? "default" : "destructive"}
                  className="text-[10px]"
                >
                  {inspectorData.status}
                </Badge>
              </div>

              <div className="space-y-1">
                <span className="text-muted-foreground text-[10px]">Parameter Input Tool:</span>
                <pre className="bg-muted/40 p-2.5 rounded border font-mono text-[11px] text-foreground overflow-x-auto max-h-40">
                  {JSON.stringify(inspectorData.params, null, 2)}
                </pre>
              </div>

              <div className="space-y-1">
                <span className="text-muted-foreground text-[10px]">Hasil Respons Dari Backend:</span>
                <pre className="bg-muted/40 p-2.5 rounded border font-mono text-[11px] text-foreground overflow-x-auto max-h-64">
                  {JSON.stringify(inspectorData.result, null, 2)}
                </pre>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
