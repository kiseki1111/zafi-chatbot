"use client";

import { useState, useRef, useEffect, useMemo } from "react";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Bot,
  Send,
  User,
  Terminal,
  Sparkles,
  Zap,
  RotateCcw,
  Search,
  ShieldCheck,
  ShieldAlert,
  RefreshCw,
  ChevronLeft,
  ArrowUpRight,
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
  sender: "user" | "bot" | "system";
  text: string;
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
  const [input, setInput] = useState("");
  const [isTyping, setIsTyping] = useState(false);
  const [inspectorData, setInspectorData] = useState<ToolCallTrace | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const loadWhitelist = async (showToast = false) => {
    setIsLoadingWhitelist(true);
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

      setWhitelist(items);
      setActivePhone((prev) => {
        if (prev && items.some((i) => i.phone === prev)) return prev;
        const firstActive = items.find((i) => i.enabled) || items[0];
        return firstActive?.phone || "";
      });

      if (showToast) {
        toast.success(`Memuat ${items.length} nomor dari Whitelist Nomor WA`);
      }
    } catch {
      if (showToast) toast.error("Gagal memuat daftar whitelist");
    } finally {
      setIsLoadingWhitelist(false);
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
    loadWhitelist(false);
    loadAssistantSession();
  }, [user?.tenantId]);

  // 1. Muat riwayat percakapan nyata dari database saat berpindah kontak whitelist
  useEffect(() => {
    if (!activePhone) return;
    let cancelled = false;
    fetch(`/api/v1/hris/assistant/messages?phone=${encodeURIComponent(activePhone)}&take=50`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (cancelled || !json) return;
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
            timestamp: nowWib(r.createdAt),
            toolCall: tcs[0],
            toolCalls: tcs,
          };
        });

        setMessagesByPhone((prev) => ({
          ...prev,
          [activePhone]: mapped,
        }));

        const lastWithTool = [...mapped].reverse().find((m) => m.toolCall);
        if (lastWithTool?.toolCall) {
          setInspectorData(lastWithTool.toolCall);
        }
      })
      .catch(() => null);

    return () => {
      cancelled = true;
    };
  }, [activePhone]);

  // 2. SSE Live Stream (Realtime seperti Bot WhatsApp / Chatbot CS)
  useEffect(() => {
    let eventSource: EventSource | null = null;
    try {
      eventSource = new EventSource("/api/v1/hris/assistant/stream");
      eventSource.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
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

          if (payload?.type === "message" && payload?.data?.message) {
            const raw = payload.data.message;
            const tcs: ToolCallTrace[] = Array.isArray(raw.toolCalls) ? raw.toolCalls : [];
            const liveMsg: ChatMessage = {
              id: raw.id,
              sender: raw.sender || "bot",
              text: raw.content || "",
              timestamp: nowWib(raw.createdAt),
              toolCall: tcs[0],
              toolCalls: tcs,
            };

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

            if (targetPhone === activePhone && tcs[0]) {
              setInspectorData(tcs[0]);
            }
          }
        } catch {
          // ignore malformed SSE event
        }
      };
    } catch {
      // ignore EventSource init error
    }

    return () => {
      if (eventSource) eventSource.close();
    };
  }, [activePhone]);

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
        await loadWhitelist(false);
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
    if (!q || isTyping || !activeContact) return;

    const targetPhone = activeContact.phone;
    const baseMessages = messagesByPhone[targetPhone]?.length
      ? messagesByPhone[targetPhone]
      : [welcomeMessageFor(activeContact)];

    const userMsg: ChatMessage = {
      id: "u-temp-" + Date.now(),
      sender: "user",
      text: q,
      timestamp: nowWib(),
    };

    setMessagesByPhone((prev) => ({
      ...prev,
      [targetPhone]: [...baseMessages, userMsg],
    }));
    if (!customText) setInput("");
    setIsTyping(true);

    try {
      const res = await fetch("/api/v1/hris/assistant/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: targetPhone, text: q }),
      });

      const json = await res.json();
      const data = json?.data ?? json;

      if (!res.ok) {
        throw new Error(data?.message || "Gagal menghubungi layanan Asisten HRIS");
      }

      if (data?.blockedByWhitelist) {
        const blockedMsg: ChatMessage = {
          id: "sys-" + Date.now(),
          sender: "system",
          text:
            data.reason ||
            `Nomor +${targetPhone} diblokir atau tidak aktif di Whitelist Nomor WA.`,
          timestamp: nowWib(),
        };
        setMessagesByPhone((prev) => ({
          ...prev,
          [targetPhone]: [...(prev[targetPhone] || baseMessages), blockedMsg],
        }));
        return;
      }

      const toolCalls: ToolCallTrace[] = Array.isArray(data?.toolCalls)
        ? data.toolCalls
        : Array.isArray(data?.toolsUsed) && data.toolsUsed.length > 0
          ? data.toolsUsed.map((name: string) => ({
              name,
              params: { phone: targetPhone },
              result: { handled: true },
              status: "SUCCESS" as const,
            }))
          : [];

      const primaryTool = toolCalls[0];
      const botMsgId = data?.botMessageId || "b-" + Date.now();
      const botMsg: ChatMessage = {
        id: botMsgId,
        sender: "bot",
        text:
          data?.reply ||
          (data?.handled === false
            ? data?.reason || "Pesan tidak diproses oleh asisten."
            : "Maaf, asisten tidak mengembalikan jawaban."),
        timestamp: nowWib(),
        toolCall: primaryTool,
        toolCalls,
      };

      setMessagesByPhone((prev) => {
        const list = prev[targetPhone] || baseMessages;
        const reconciled = data?.userMessageId
          ? list.map((m) => (m.id === userMsg.id ? { ...m, id: data.userMessageId } : m))
          : list;
        if (reconciled.some((m) => m.id === botMsg.id)) {
          return { ...prev, [targetPhone]: reconciled };
        }
        return { ...prev, [targetPhone]: [...reconciled, botMsg] };
      });
      if (primaryTool) {
        setInspectorData(primaryTool);
      }
    } catch (err: any) {
      const errMsg: ChatMessage = {
        id: "err-" + Date.now(),
        sender: "system",
        text: err?.message || "Terjadi kesalahan saat menghubungi backend Asisten HRIS.",
        timestamp: nowWib(),
      };
      setMessagesByPhone((prev) => ({
        ...prev,
        [targetPhone]: [...(prev[targetPhone] || baseMessages), errMsg],
      }));
    } finally {
      setIsTyping(false);
    }
  };

  return (
    <div className="flex flex-col flex-1 h-[calc(100dvh-7.5rem)] min-h-0 gap-2">
      {/* ===== Top Status & Whitelist Summary Bar (Patokan: Bot WhatsApp) ===== */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-card border rounded-xl shadow-2xs shrink-0">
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
                  : assistantSession?.status === "starting"
                    ? "bg-amber-500"
                    : "bg-zinc-400"
              )}
            />
            <span className="text-xs font-semibold text-foreground truncate">
              {assistantSession?.name || "Asisten Internal HRIS"}
            </span>
          </div>
          {assistantSession?.status === "working" && (
            <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-full">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
              WA Terhubung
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
            onClick={() => loadWhitelist(true)}
            disabled={isLoadingWhitelist}
            className="h-7 px-2 text-[11px] gap-1"
            title="Muat ulang daftar whitelist"
          >
            <RefreshCw className={cn("h-3 w-3", isLoadingWhitelist && "animate-spin")} />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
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

      {/* ===== Main 3-Column Layout (Patokan: Bot WhatsApp) ===== */}
      <div className="flex-1 flex gap-3 min-h-0">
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

              {/* Message Stream */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3.5">
                {activeMessages.map((m) => (
                  <div
                    key={m.id}
                    className={cn(
                      "flex gap-2.5 max-w-[85%]",
                      m.sender === "user"
                        ? "ml-auto flex-row-reverse"
                        : m.sender === "system"
                          ? "mx-auto max-w-[95%]"
                          : "mr-auto"
                    )}
                  >
                    {m.sender !== "system" && (
                      <Avatar className="h-7 w-7 shrink-0 text-[10px]">
                        <AvatarFallback
                          className={
                            m.sender === "user"
                              ? "bg-emerald-600 text-white"
                              : "bg-muted text-foreground"
                          }
                        >
                          {m.sender === "user" ? (
                            <User className="h-3.5 w-3.5" />
                          ) : (
                            <Bot className="h-3.5 w-3.5 text-emerald-600" />
                          )}
                        </AvatarFallback>
                      </Avatar>
                    )}

                    <div className="space-y-1.5">
                      <div
                        className={cn(
                          "p-3 rounded-2xl text-xs leading-relaxed whitespace-pre-wrap",
                          m.sender === "user"
                            ? "bg-emerald-600 text-white rounded-tr-xs"
                            : m.sender === "system"
                              ? "bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-center"
                              : "bg-muted/70 text-foreground border border-border/60 rounded-tl-xs"
                        )}
                      >
                        <p>{m.text}</p>
                      </div>

                      {m.toolCalls && m.toolCalls.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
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

                      <p className="text-[9px] text-muted-foreground px-1">{m.timestamp}</p>
                    </div>
                  </div>
                ))}

                {isTyping && (
                  <div className="flex gap-2.5 max-w-[80%]">
                    <Avatar className="h-7 w-7 shrink-0 text-[10px]">
                      <AvatarFallback className="bg-muted text-foreground">
                        <Bot className="h-3.5 w-3.5 text-emerald-600 animate-pulse" />
                      </AvatarFallback>
                    </Avatar>
                    <div className="bg-muted/60 p-3 rounded-2xl rounded-tl-xs text-xs text-muted-foreground flex items-center gap-1">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-ping mr-1" />
                      Asisten sedang memeriksa data HRIS...
                    </div>
                  </div>
                )}
                <div ref={scrollRef} />
              </div>

              {/* Quick Prompt Chips */}
              <div className="px-4 py-2 bg-muted/20 border-t border-border/40 flex items-center gap-1.5 overflow-x-auto text-[11px]">
                <span className="text-muted-foreground font-medium shrink-0 flex items-center gap-1">
                  <Sparkles className="h-3 w-3 text-emerald-600" /> Contoh:
                </span>
                <button
                  onClick={() => handleSend("Berapa sisa cuti tahunan saya?")}
                  className="px-2.5 py-1 bg-background hover:bg-muted rounded-full border border-border/60 text-muted-foreground hover:text-foreground whitespace-nowrap cursor-pointer transition-colors"
                >
                  Sisa Cuti Saya
                </button>
                <button
                  onClick={() => handleSend("Bagaimana rekap presensi saya bulan ini?")}
                  className="px-2.5 py-1 bg-background hover:bg-muted rounded-full border border-border/60 text-muted-foreground hover:text-foreground whitespace-nowrap cursor-pointer transition-colors"
                >
                  Rekap Presensi Saya
                </button>
                <button
                  onClick={() => handleSend("Cek slip gaji terbaru saya")}
                  className="px-2.5 py-1 bg-background hover:bg-muted rounded-full border border-border/60 text-muted-foreground hover:text-foreground whitespace-nowrap cursor-pointer transition-colors"
                >
                  Slip Gaji Terbaru
                </button>
                {activeContact.isHrOrManager && (
                  <>
                    <button
                      onClick={() => handleSend("Bagaimana rekap presensi seluruh karyawan hari ini?")}
                      className="px-2.5 py-1 bg-background hover:bg-muted rounded-full border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 whitespace-nowrap cursor-pointer transition-colors"
                    >
                      Presensi Hari Ini
                    </button>
                    <button
                      onClick={() => handleSend("Ada pengajuan cuti atau izin yang menunggu persetujuan?")}
                      className="px-2.5 py-1 bg-background hover:bg-muted rounded-full border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 whitespace-nowrap cursor-pointer transition-colors"
                    >
                      Pengajuan Menunggu
                    </button>
                  </>
                )}
              </div>

              {/* Chat Input */}
              <div className="p-3 border-t border-border/60 bg-background flex items-center gap-2">
                <Input
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleSend()}
                  placeholder={`Kirim pesan sebagai ${activeContact.employeeName} (+${activeContact.phone})...`}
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
            </>
          )}
        </Card>

        {/* ----- Right: Tool Call Inspector Panel ----- */}
        <div className="hidden lg:flex w-80 bg-card rounded-xl border border-border/80 shadow-xs p-4 flex-col space-y-3.5 shrink-0">
          <div className="flex items-center gap-2 border-b border-border/60 pb-3">
            <Terminal className="h-4 w-4 text-emerald-600" />
            <h3 className="font-semibold text-xs text-foreground">Inspector Pemanggilan Tool</h3>
          </div>

          {inspectorData ? (
            <div className="space-y-3 text-xs flex-1 overflow-y-auto">
              <div className="p-2.5 rounded bg-muted/50 border border-border/60 space-y-1">
                <span className="text-muted-foreground text-[10px]">Fungsi Yang Dijalankan:</span>
                <p className="font-mono font-bold text-foreground">{inspectorData.name}</p>
                <div className="pt-1">
                  <Badge
                    variant={inspectorData.status === "SUCCESS" ? "default" : "destructive"}
                    className="text-[9px]"
                  >
                    Status: {inspectorData.status}
                  </Badge>
                </div>
              </div>

              <div className="space-y-1">
                <span className="text-muted-foreground text-[10px]">Parameter Input Tool:</span>
                <pre className="bg-muted/40 p-2 rounded border font-mono text-[10px] text-foreground overflow-x-auto">
                  {JSON.stringify(inspectorData.params, null, 2)}
                </pre>
              </div>

              <div className="space-y-1">
                <span className="text-muted-foreground text-[10px]">Hasil Respons Dari Backend:</span>
                <pre className="bg-muted/40 p-2 rounded border font-mono text-[10px] text-foreground overflow-x-auto max-h-72">
                  {JSON.stringify(inspectorData.result, null, 2)}
                </pre>
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center p-4 text-muted-foreground space-y-2">
              <Zap className="h-8 w-8 text-muted-foreground/40" />
              <p className="text-xs">
                Kirim pesan ke Asisten untuk melihat tracing pemanggilan tool HRIS secara real-time di sini.
              </p>
            </div>
          )}

          <div className="pt-2 border-t border-border/60 text-[10px] text-muted-foreground space-y-1">
            <div className="flex items-center justify-between">
              <span>Penegakan Whitelist:</span>
              <span className="text-emerald-600 font-semibold">Aktif ({activeCount}/{whitelist.length})</span>
            </div>
            <div className="flex items-center justify-between">
              <span>Model LLM:</span>
              <span className="font-mono text-foreground font-semibold">gpt-4o-mini</span>
            </div>
            <div className="flex items-center justify-between">
              <span>Enkripsi Token:</span>
              <span className="text-emerald-600 font-semibold">HS256 Verified</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
