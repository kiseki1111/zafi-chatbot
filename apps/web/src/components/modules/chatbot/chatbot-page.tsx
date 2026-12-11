"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { extractWahaSessions, normalizeWahaStatus } from "@/lib/waha-session";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Search,
  Phone,
  Info,
  Paperclip,
  Smile,
  Send,
  Bot,
  Check,
  CheckCheck,
  X,
  BatteryMedium,
  BatteryLow,
  Zap,
  MessageCircle,
  ChevronLeft,
  Plus,
  UserCheck,
  Sparkles,
  UserCog,
  Image as ImageIcon,
  Users,
  Play,
  Pause,
  Mic,
  FileText,
  HelpCircle,
  Flame,
  Clock,
  Loader2,
  AlertCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useMenuGuide } from "@/lib/use-menu-guide";
import { MenuGuideBanner } from "@/components/dashboard/menu-guide-banner";
import type {
  Contact,
  ChatMessage,
  MessageStatus,
} from "@/lib/types";
import { useAuthStore } from "@/lib/auth-store";
import { useAppStore } from "@/lib/app-store";
import { MOCK_CHATS, MOCK_CHAT_MESSAGES, DEFAULT_MOCK_MESSAGES } from "@/lib/mock-data";

// ---------- Helpers ----------

type Stage = Contact["stage"];

const STAGE_META: Record<Stage, { label: string; dot: string; badge: string }> = {
  lead: {
    label: "Lead",
    dot: "bg-zinc-400",
    badge: "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300",
  },
  prospect: {
    label: "Prospek",
    dot: "bg-teal-500",
    badge: "bg-teal-100 text-teal-700 dark:bg-teal-950/40 dark:text-teal-300",
  },
  negotiation: {
    label: "Negosiasi",
    dot: "bg-amber-500",
    badge: "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
  },
  customer: {
    label: "Customer",
    dot: "bg-emerald-500",
    badge:
      "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
  },
};

const TAG_META: Record<string, string> = {
  VIP: "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
  Cash:
    "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
  KPR: "bg-teal-100 text-teal-700 dark:bg-teal-950/40 dark:text-teal-300",
  Investor:
    "bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300",
  Sewa: "bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300",
};

function tagClass(tag: string): string {
  return TAG_META[tag] ?? "bg-muted text-muted-foreground";
}

function initials(name: string): string {
  if (!name || name.startsWith("+") || /^\d+$/.test(name.replace(/\D/g, "") && name)) return "+";
  return name
    .split(" ")
    .filter(Boolean)
    .map((s) => s[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

// Canned Indonesian AI auto-replies (used when "AI aktif" is on)
const AI_REPLIES: string[] = [
  "Baik, saya bantu cek ketersediaannya ya, Bapak/Ibu.",
  "Untuk properti tersebut, DP mulai 20%. Mau saya kirimkan simulasi?",
  "Terima kasih infonya. Boleh saya jadwalkan survey akhir pekan ini?",
  "Saya catat permintaan Anda dan akan koordinasi dengan agent terkait.",
  "Harga masih dapat dibicarakan. Mau saya bantu negosiasi terbaik?",
  "Baik, saya kirimkan brosur & foto lengkapnya sekarang ya.",
];

const AI_SUGGESTIONS: string[] = [
  "Halo! Terima kasih sudah menghubungi. Ada yang bisa saya bantu terkait properti impian Anda?",
  "Baik, saya bantu cek ketersediaannya ya, Bapak/Ibu.",
  "Untuk properti ini DP mulai 20%, tenor KPR hingga 20 tahun. Mau saya kirim simulasi?",
  "Bisa saya jadwalkan survey lokasi akhir pekan ini?",
];

let msgCounter = 1000;
function nextMsgId(): string {
  msgCounter += 1;
  return `m-${msgCounter}`;
}

function nowTime(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes(),
  ).padStart(2, "0")}`;
}

// ponytail: native 24-hour time formatting (HH:mm) matching WhatsApp standard
function formatTime24(dateInput?: string | number | Date | null): string {
  if (!dateInput) return nowTime();
  let d = new Date(dateInput);
  if (isNaN(d.getTime()) && typeof dateInput === "string") {
    d = new Date(`1970-01-01 ${dateInput}`);
  }
  if (isNaN(d.getTime())) return String(dateInput);
  return `${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes(),
  ).padStart(2, "0")}`;
}

// ponytail: extract date grouping key (YYYY-MM-DD) for message separators
function getMessageDateKey(msg: ChatMessage): string {
  if (msg.createdAt) {
    const d = new Date(msg.createdAt);
    if (!isNaN(d.getTime())) {
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }
  }
  if (msg.timestamp && (msg.timestamp === "Kemarin" || msg.timestamp.includes("Mei"))) {
    return msg.timestamp;
  }
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

// ponytail: WhatsApp-style date badge: "Hari ini", "Kemarin", or "DD/MM/YYYY" (e.g. 21/10/2026)
function formatChatDateBadge(dateKey: string): string {
  if (dateKey === "Kemarin") return "Kemarin";
  if (!dateKey.includes("-")) return dateKey;

  const [y, m, d] = dateKey.split("-").map(Number);
  if (!y || !m || !d) return dateKey;

  const msgDate = new Date(y, m - 1, d);
  const now = new Date();
  const isToday =
    msgDate.getDate() === now.getDate() &&
    msgDate.getMonth() === now.getMonth() &&
    msgDate.getFullYear() === now.getFullYear();
  if (isToday) return "Hari ini";

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    msgDate.getDate() === yesterday.getDate() &&
    msgDate.getMonth() === yesterday.getMonth() &&
    msgDate.getFullYear() === yesterday.getFullYear();
  if (isYesterday) return "Kemarin";

  return `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
}

// ponytail: format contact list timestamp to 24-hour time or date
function formatContactLastMessageAt(dateInput?: string | number | Date | null): string {
  if (!dateInput) return "";
  const d = new Date(dateInput);
  if (isNaN(d.getTime())) return String(dateInput);

  const now = new Date();
  const isToday =
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();
  if (isToday) return formatTime24(d);

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getDate() === yesterday.getDate() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getFullYear() === yesterday.getFullYear();
  if (isYesterday) return "Kemarin";

  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
}

// ---------- Sub-components ----------

function normalizeMessageStatus(rawStatus?: string | null): MessageStatus {
  const s = String(rawStatus || "").trim().toUpperCase();
  if (s === "SENT") return "sent";
  if (s === "DELIVERED") return "delivered";
  if (s === "READ" || s === "PLAYED") return "read";
  if (s === "ERROR" || s === "FAILED") return "failed";
  return "pending";
}

const CONFIRMED_OUTGOING_STATUSES = new Set([
  "SENT",
  "DELIVERED",
  "READ",
  "PLAYED",
]);

function isVisibleChatMessage(raw: {
  senderType?: string | null;
  status?: string | null;
}): boolean {
  const sender = String(raw?.senderType || "").trim().toLowerCase();
  if (sender === "customer") return true;
  const st = String(raw?.status || "").trim().toUpperCase();
  return CONFIRMED_OUTGOING_STATUSES.has(st);
}

function StatusTicks({ status }: { status: MessageStatus }) {
  if (status === "pending")
    return <Clock className="h-3.5 w-3.5 text-white/70" aria-label="Mengirim" />;
  if (status === "sent")
    return <Check className="h-3.5 w-3.5 text-white/70" aria-label="Terkirim" />;
  if (status === "delivered")
    return (
      <CheckCheck
        className="h-3.5 w-3.5 text-white/70"
        aria-label="Sampai"
      />
    );
  if (status === "read")
    return (
      <CheckCheck
        className="h-3.5 w-3.5 text-sky-200"
        aria-label="Dibaca"
      />
    );
  return <X className="h-3.5 w-3.5 text-rose-300" aria-label="Gagal" />;
}

function formatMediaUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  // ponytail: proxy WAHA internal files if not downloaded locally
  if (url.includes('/api/files/')) {
    const pathPart = url.substring(url.indexOf('/api/files/'));
    return `/api/waha/files/${pathPart.replace('/api/files/', '')}`;
  }
  return url;
}

function formatAudioTime(seconds: number): string {
  if (isNaN(seconds) || seconds <= 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

const WAVEFORM_BARS = [
  30, 50, 75, 40, 65, 85, 35, 95, 60, 45, 80, 55, 35, 70, 90, 50, 40, 80, 65, 45, 85, 70, 40, 60, 80, 50, 35, 55
];

function WhatsAppVoicePlayer({
  src,
  isOut,
  contactName,
}: {
  src: string;
  isOut?: boolean;
  contactName?: string;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);

  // ponytail: muat audio ke memory Blob URL agar ekstensi download manager (seperti IDM) tidak mencegat pemutaran
  useEffect(() => {
    let isMounted = true;
    let objectUrl: string | null = null;

    if (!src) return;

    fetch(src)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        if (isMounted) {
          objectUrl = URL.createObjectURL(blob);
          setBlobUrl(objectUrl);
        }
      })
      .catch(() => {
        if (isMounted) setBlobUrl(src);
      });

    return () => {
      isMounted = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [src]);

  const togglePlay = async () => {
    if (!audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
    } else {
      try {
        await audioRef.current.play();
      } catch {
        if (audioRef.current) {
          audioRef.current.load();
          audioRef.current.play().catch(() => {});
        }
      }
    }
  };

  const toggleSpeed = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!audioRef.current) return;
    const nextSpeed = playbackSpeed === 1 ? 1.5 : playbackSpeed === 1.5 ? 2 : 1;
    audioRef.current.playbackRate = nextSpeed;
    setPlaybackSpeed(nextSpeed);
  };

  const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!audioRef.current || !duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    audioRef.current.currentTime = pos * duration;
    setCurrentTime(pos * duration);
  };

  const progress = duration > 0 ? currentTime / duration : 0;

  return (
    <div className="flex items-center gap-2.5 py-1 min-w-[240px] max-w-[290px] select-none">
      {/* Play/Pause Button */}
      <button
        type="button"
        onClick={togglePlay}
        className={cn(
          "h-9 w-9 shrink-0 rounded-full flex items-center justify-center transition-transform active:scale-95 shadow-sm",
          isOut
            ? "bg-white text-emerald-700 hover:bg-zinc-100"
            : "bg-emerald-600 text-white hover:bg-emerald-700"
        )}
        aria-label={isPlaying ? "Jeda" : "Putar"}
      >
        {isPlaying ? (
          <Pause className="h-4 w-4 fill-current" />
        ) : (
          <Play className="h-4 w-4 fill-current ml-0.5" />
        )}
      </button>

      {/* Waveform & Scrubber */}
      <div className="flex-1 flex flex-col justify-center gap-0.5">
        <div
          onClick={handleSeek}
          className="relative flex items-center gap-[2.5px] h-6 cursor-pointer py-1"
        >
          {/* Waveform bars */}
          {WAVEFORM_BARS.map((heightPercent, idx) => {
            const barPos = idx / WAVEFORM_BARS.length;
            const isPlayed = progress >= barPos;
            return (
              <div
                key={idx}
                className="flex-1 flex items-center justify-center h-full"
              >
                <div
                  style={{ height: `${heightPercent}%` }}
                  className={cn(
                    "w-[2px] sm:w-[2.5px] rounded-full transition-colors",
                    isPlayed
                      ? isOut
                        ? "bg-white"
                        : "bg-emerald-600 dark:bg-emerald-400"
                      : isOut
                      ? "bg-white/40"
                      : "bg-zinc-300 dark:bg-zinc-600"
                  )}
                />
              </div>
            );
          })}

          {/* Scrubber Green Dot */}
          <div
            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-3.5 w-3.5 rounded-full bg-emerald-500 border-2 border-white shadow-sm pointer-events-none transition-all"
            style={{
              left: `${Math.min(98, Math.max(2, progress * 100))}%`,
            }}
          />
        </div>

        {/* Time & Speed indicator */}
        <div className="flex items-center justify-between text-[11px] leading-none font-medium opacity-80">
          <span>{formatAudioTime(currentTime || duration)}</span>
          <button
            type="button"
            onClick={toggleSpeed}
            className={cn(
              "px-1.5 py-0.5 rounded-full text-[10px] font-bold transition-colors leading-none",
              isOut
                ? "bg-white/20 hover:bg-white/30 text-white"
                : "bg-zinc-200 dark:bg-zinc-800 hover:bg-zinc-300 text-zinc-700 dark:text-zinc-200"
            )}
          >
            {playbackSpeed}x
          </button>
        </div>
      </div>

      {/* Avatar on the right with Mic Badge (like WhatsApp VN) */}
      <div className="relative shrink-0 ml-1">
        <Avatar className="h-10 w-10 border border-zinc-200/50 dark:border-zinc-700/50 shadow-xs">
          <AvatarFallback
            className={cn(
              "text-xs font-bold",
              isOut
                ? "bg-emerald-800 text-white"
                : "bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200"
            )}
          >
            {initials(contactName || "User")}
          </AvatarFallback>
        </Avatar>
        <div className="absolute -bottom-0.5 -left-0.5 bg-white dark:bg-zinc-950 rounded-full p-0.5 shadow-xs border border-zinc-200 dark:border-zinc-800">
          <Mic className="h-3 w-3 text-emerald-500 fill-emerald-500" />
        </div>
      </div>

      <audio
        ref={audioRef}
        src={blobUrl || undefined}
        preload="auto"
        onTimeUpdate={() => {
          if (audioRef.current) {
            setCurrentTime(audioRef.current.currentTime);
            if (!duration && audioRef.current.duration) {
              setDuration(audioRef.current.duration);
            }
          }
        }}
        onLoadedMetadata={() => {
          if (audioRef.current) {
            setDuration(audioRef.current.duration);
          }
        }}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => {
          setIsPlaying(false);
          setCurrentTime(0);
        }}
        onError={() => {
          setIsPlaying(false);
        }}
      />
    </div>
  );
}

function MessageBubble({
  msg,
  contactName,
}: {
  msg: ChatMessage;
  contactName: string;
}) {
  const isOut = msg.direction === "out";
  const isCall = msg.messageType === "call";
  const isDoc = (msg.messageType === "document" || /\.(pdf|doc|docx|xls|xlsx|csv|txt)($|\?)/i.test(msg.mediaUrl || "")) && Boolean(msg.mediaUrl);
  const isImage = (msg.messageType === "image" || (!isDoc && /\.(jpg|jpeg|png|webp|gif)($|\?)/i.test(msg.mediaUrl || ""))) && Boolean(msg.mediaUrl);
  const isVideo = (msg.messageType === "video" || (!isDoc && /\.(mp4|mov|avi|webm|mkv)($|\?)/i.test(msg.mediaUrl || ""))) && Boolean(msg.mediaUrl);
  const isAudio =
    (msg.messageType === "audio" ||
      msg.messageType === "ptt" ||
      msg.messageType === "voice" ||
      /\.(ogg|oga|opus|mp3|wav|m4a)($|\?)/i.test(msg.mediaUrl || "")) &&
    Boolean(msg.mediaUrl);

  if (isCall) {
    return (
      <div className="flex w-full justify-center my-2">
        <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-[11px] font-medium shadow-xs">
          <Phone className="h-3 w-3 text-amber-600" />
          <span>{msg.text || "Panggilan WhatsApp masuk (Otomatis ditolak)"}</span>
          <span className="text-[9px] opacity-70 ml-1">{msg.timestamp}</span>
        </div>
      </div>
    );
  }
  return (
    <div
      className={cn(
        "flex w-full gap-2 mb-2",
        isOut ? "justify-end" : "justify-start",
      )}
    >
      {!isOut && (
        <Avatar className="h-7 w-7 mt-auto shrink-0">
          <AvatarFallback className="text-[10px] bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300">
            {initials(contactName)}
          </AvatarFallback>
        </Avatar>
      )}
      <div
        className={cn(
          "max-w-[78%] sm:max-w-[68%] px-3 py-2 rounded-2xl shadow-sm text-sm leading-relaxed",
          isOut
            ? "bg-emerald-600 text-white rounded-br-sm"
            : "bg-background border rounded-bl-sm",
        )}
      >
        {msg.isFollowUp ? (
          <div
            className={cn(
              "mb-1 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold",
              isOut
                ? "bg-amber-400/20 text-amber-100 border border-amber-300/30"
                : "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300",
            )}
          >
            <Sparkles className="h-3 w-3" /> Follow-Up AI
          </div>
        ) : msg.isAI ? (
          <div
            className={cn(
              "mb-1 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold",
              isOut
                ? "bg-white/20 text-white"
                : "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
            )}
          >
            <Bot className="h-3 w-3" /> AI
          </div>
        ) : null}
        {msg.senderName && !msg.isAI && !msg.isFollowUp && isOut && (
          <div className="mb-1 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold bg-white/20 text-white">
            <UserCog className="h-3 w-3" /> {msg.senderName}
          </div>
        )}
        {isImage ? (
          <img
            src={msg.mediaUrl}
            alt={msg.text || "gambar"}
            className="rounded-lg max-w-full max-h-64 object-cover mb-1"
            onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
          />
        ) : null}
        {isVideo ? (
          <video
            src={msg.mediaUrl}
            controls
            preload="metadata"
            className="rounded-lg max-w-full max-h-64 object-cover mb-1 bg-black"
          />
        ) : null}
        {isDoc ? (
          <a
            href={msg.mediaUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              "flex items-center gap-2 p-2 rounded-lg border mb-1 text-xs transition-colors",
              isOut
                ? "bg-white/10 hover:bg-white/20 border-white/20 text-white"
                : "bg-muted/60 hover:bg-muted border-border text-foreground",
            )}
          >
            <FileText className="h-5 w-5 shrink-0 text-amber-400" />
            <div className="overflow-hidden">
              <p className="font-medium truncate">{msg.text || "Dokumen Lampiran"}</p>
              <p className="text-[10px] opacity-75">Klik untuk mengunduh / membuka</p>
            </div>
          </a>
        ) : null}
        {isAudio ? (
          <WhatsAppVoicePlayer
            src={msg.mediaUrl!}
            isOut={isOut}
            contactName={isOut ? (msg.isAI ? "AI" : msg.senderName || "Admin") : contactName}
          />
        ) : null}
        {/* Untuk pesan image/video/audio: sembunyikan placeholder caption default */}
        {msg.text &&
          !(
            (msg.messageType === "image" || msg.messageType === "video" || msg.messageType === "audio" || msg.messageType === "ptt") &&
            (msg.text === "Mengirim foto" || msg.text === "Mengirim video" || msg.text === "Mengirim pesan suara" || msg.text?.startsWith("Mengirim "))
          ) && (
          <p className="whitespace-pre-wrap break-words">{msg.text}</p>
        )}
        <div
          className={cn(
            "mt-1 flex items-center gap-1 justify-end text-[10px]",
            isOut ? "text-white/80" : "text-muted-foreground",
          )}
        >
          <span>{msg.timestamp}</span>
          {isOut && <StatusTicks status={msg.status} />}
        </div>
      </div>
    </div>
  );
}

function ContactListItem({
  contact,
  active,
  onClick,
}: {
  contact: Contact;
  active: boolean;
  onClick: () => void;
}) {
  const stage = STAGE_META[contact.stage];
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
      className={cn(
        "w-full grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 rounded-lg p-3 text-left transition-all duration-150 ease-out cursor-pointer select-none outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 active:scale-[0.98]",
        active
          ? "bg-emerald-50 dark:bg-emerald-950/30 ring-1 ring-emerald-200 dark:ring-emerald-800 shadow-xs"
          : "hover:bg-muted/60 hover:translate-x-0.5",
      )}
    >
      <div className="relative shrink-0">
        <Avatar className="h-10 w-10">
          {contact.avatar && (
            <AvatarImage src={contact.avatar} alt={contact.name} className="object-cover" />
          )}
          <AvatarFallback className="text-xs bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300">
            {initials(contact.name)}
          </AvatarFallback>
        </Avatar>
        <span
          className={cn(
            "absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-background",
            stage.dot,
          )}
          title={stage.label}
        />
      </div>
        <div className="min-w-0 flex-1 flex flex-col justify-center">
          <div className="grid grid-cols-[1fr_auto] items-center gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <p className="text-sm font-medium truncate">{contact.name}</p>
              {contact.metadata?.leadScore === "HOT" && (
                <span
                  title={`Hot Lead: ${contact.metadata?.hotTriggerReason || "Minat kuat"}`}
                  className="shrink-0 inline-flex items-center justify-center rounded-full bg-red-100 dark:bg-red-950/60 p-0.5 text-red-600 dark:text-red-400"
                >
                  <Flame className="h-3 w-3" />
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] text-muted-foreground">
                {contact.lastMessageAt}
              </span>
            </div>
          </div>
          <p className="text-xs text-muted-foreground truncate mt-0.5">
            {contact.lastMessage}
          </p>
          <div className="flex flex-wrap gap-1 mt-1">
            {contact.mode === "human" ? (
              <span className="inline-flex items-center rounded px-1 py-0 text-[10px] font-medium bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 gap-0.5">
                <UserCog className="h-2.5 w-2.5" />
                {contact.assignedToName ? contact.assignedToName : "Admin"}
              </span>
            ) : (
              <span className="inline-flex items-center rounded px-1 py-0 text-[10px] font-medium bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 gap-0.5">
                <span className="relative flex h-2 w-2 mr-0.5">
                  <span className="animate-pulse absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                </span>
                <Bot className="h-2.5 w-2.5" /> Bot
              </span>
            )}
            {contact.tags.slice(0, 2).map((t) => (
              <span
                key={t}
                className={cn(
                  "inline-flex items-center rounded px-1 py-0 text-[9px] font-medium",
                  tagClass(t),
                )}
              >
                {t}
              </span>
            ))}
          </div>
        </div>
    </div>
  );
}

function ContactInfoPanel({
  contact,
  onStageChange,
  onRemoveTag,
  onAddTag,
  newTag,
  setNewTag,
  notes,
  setNotes,
}: {
  contact: Contact;
  onStageChange: (s: Stage) => void;
  onRemoveTag: (t: string) => void;
  onAddTag: () => void;
  newTag: string;
  setNewTag: (v: string) => void;
  notes: string;
  setNotes: (v: string) => void;
}) {
  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 overflow-y-auto min-h-0">
        <div className="p-4 space-y-4">
          {/* Identity */}
          <div className="flex flex-col items-center text-center">
            <Avatar className="h-16 w-16 mb-2">
              <AvatarFallback className="text-lg bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300">
                {initials(contact.name)}
              </AvatarFallback>
            </Avatar>
            <p className="font-semibold">{contact.name}</p>
            <p className="text-xs text-muted-foreground">+{contact.phone}</p>
            <Badge
              variant="secondary"
              className={cn("mt-2", STAGE_META[contact.stage].badge)}
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full mr-1",
                  STAGE_META[contact.stage].dot,
                )}
              />
              {STAGE_META[contact.stage].label}
            </Badge>
          </div>

          <Separator />

          {/* Stage selector */}
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Tahap Pipeline</Label>
            <Select
              value={contact.stage}
              onValueChange={(v) => onStageChange(v as Stage)}
            >
              <SelectTrigger className="w-full" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="lead">Lead</SelectItem>
                <SelectItem value="prospect">Prospek</SelectItem>
                <SelectItem value="negotiation">Negosiasi</SelectItem>
                <SelectItem value="customer">Customer</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Tags */}
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Tag</Label>
            <div className="flex flex-wrap gap-1.5">
              {contact.tags.map((t) => (
                <Badge
                  key={t}
                  variant="secondary"
                  className={cn("gap-1 pr-1", tagClass(t))}
                >
                  {t}
                  <button
                    onClick={() => onRemoveTag(t)}
                    className="rounded-full hover:bg-black/10 p-0.5"
                    aria-label={`Hapus tag ${t}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </Badge>
              ))}
              {contact.tags.length === 0 && (
                <span className="text-xs text-muted-foreground">
                  Belum ada tag
                </span>
              )}
            </div>
            <div className="flex gap-1.5">
              <Input
                value={newTag}
                onChange={(e) => setNewTag(e.target.value)}
                placeholder="Tambah tag…"
                className="h-8 text-xs"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    onAddTag();
                  }
                }}
              />
              <Button
                size="icon"
                variant="outline"
                className="h-8 w-8 shrink-0"
                onClick={onAddTag}
                aria-label="Tambah tag"
              >
                <Plus className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          <Separator />

          {/* Property interest */}
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">
              Properti Diminati
            </Label>
            <p className="text-sm font-medium">{contact.propertyInterest ?? "-"}</p>
          </div>

          {/* Assigned */}
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Ditangani Oleh</Label>
            <div className="flex items-center gap-2">
              <Avatar className="h-6 w-6">
                <AvatarFallback className="text-[10px] bg-teal-100 dark:bg-teal-950/40 text-teal-700 dark:text-teal-300">
                  {initials(contact.assignedTo ?? "?")}
                </AvatarFallback>
              </Avatar>
              <span className="text-sm">{contact.assignedTo ?? "-"}</span>
            </div>
          </div>

          <Separator />

          <Separator />

          {/* Notes */}
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              Catatan / Aktivitas Terbaru
            </Label>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Tulis catatan tentang kontak ini…"
              className="min-h-[80px] text-xs resize-none"
            />
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------- Main page ----------

export function ChatbotPage() {
  const { user } = useAuthStore();
  const { activeContactId, setActiveContactId, activeSessionId, setActiveSessionId, setView } = useAppStore();
  const me = user?.name ?? "Saya";
  // Hanya akun demo (tanpa tenant nyata) yang boleh melihat percakapan contoh —
  // tenant asli dengan chat kosong/fetch gagal harus melihat state kosong, bukan chat palsu.
  const isDemoAccount =
    user?.id?.startsWith('u-') ||
    user?.email?.includes('demo') ||
    (process.env.NODE_ENV !== 'production' && !user?.tenantId);
  const [sessions, setSessions] = useState<{id: string, name: string, status: string, battery?: number}[]>([]);
  const sessionId = activeSessionId || "";
  const setSessionId = setActiveSessionId;
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  useEffect(() => {
    let isMounted = true;
    let inFlight = false;
    let stopped = false;
    let consecutiveErrors = 0;
    let lastCheckedAt = 0;
    const FOCUS_COOLDOWN_MS = 10_000;
    const ACTIVE_REFRESH_MS = 30_000;

    const markActiveSessionOffline = (targetId?: string) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (targetId && s.id !== targetId) return s;
          return s.status === "working" ? { ...s, status: "offline" } : s;
        }),
      );
    };

    const loadInitialSessions = async () => {
      const query =
        user?.tenantId && user.role !== "superadmin"
          ? `?tenantId=${user.tenantId}`
          : "";
      const res = await fetch(`/api/v1/waha/instances${query}`);
      if (res.status === 401 || res.status === 403) {
        stopped = true;
        if (isMounted) markActiveSessionOffline();
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();
      if (!isMounted) return;
      consecutiveErrors = 0;

      let mapped: { id: string; name: string; status: string }[] = [];
      const sessionsData = extractWahaSessions(data);
      if (sessionsData) {
        // Pertahankan sesi CS yang sedang terputus agar riwayat chat tetap bisa dilihat;
        // hanya kecualikan sesi asisten internal (`asisten-*`). Prioritaskan sesi WORKING di urutan atas.
        mapped = sessionsData
          .filter((d: any) => {
            const sName = String(d?.instanceName || d?.name || "").toLowerCase();
            return sName && !sName.startsWith("asisten-");
          })
          .map((d: any) => {
            return {
              id: String(d.instanceName || d.name),
              name: String(d.name || d.instanceName),
              status: normalizeWahaStatus(d.status),
            };
          })
          .sort((a, b) => {
            const aWorking = a.status === "working" ? 0 : 1;
            const bWorking = b.status === "working" ? 0 : 1;
            return aWorking - bWorking;
          });
      }

      setSessions(mapped);
      const currentSelected = sessionIdRef.current;
      if (mapped.length === 1) {
        if (currentSelected !== mapped[0].id) setSessionId(mapped[0].id);
      } else if (mapped.length > 1) {
        if (!currentSelected || !mapped.some((m) => m.id === currentSelected)) {
          setSessionId(mapped[0].id);
        }
      } else if (currentSelected) {
        setSessionId("");
      }
    };

    const refreshActiveSessionStatus = async (activeName: string) => {
      const res = await fetch(
        `/api/v1/waha/instances/${encodeURIComponent(activeName)}/status?lightweight=1`,
      );
      if (res.status === 401 || res.status === 403) {
        stopped = true;
        if (isMounted) markActiveSessionOffline(activeName);
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const raw = await res.json();
      if (!isMounted) return;
      consecutiveErrors = 0;
      const payload = raw?.data ?? raw;
      const nextStatus = normalizeWahaStatus(payload?.status);
      setSessions((prev) =>
        prev.map((s) => (s.id === activeName ? { ...s, status: nextStatus } : s)),
      );
    };

    const refreshSessions = async (force = false) => {
      if (!isMounted || stopped || inFlight) return;
      if (!force && typeof document !== "undefined" && document.hidden) return;
      const now = Date.now();
      if (!force && now - lastCheckedAt < FOCUS_COOLDOWN_MS) return;

      inFlight = true;
      lastCheckedAt = now;
      const currentSelected = sessionIdRef.current;
      try {
        if (force || !currentSelected) {
          await loadInitialSessions();
        } else {
          await refreshActiveSessionStatus(currentSelected);
        }
      } catch {
        consecutiveErrors += 1;
        if (isMounted) markActiveSessionOffline(currentSelected || undefined);
      } finally {
        inFlight = false;
      }
    };

    refreshSessions(true);

    const onActiveFocus = () => {
      if (!stopped) {
        consecutiveErrors = 0;
        refreshSessions(false);
      }
    };
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        onActiveFocus();
      }
    };
    const interval = setInterval(() => {
      if (consecutiveErrors >= 5) return;
      refreshSessions(false);
    }, ACTIVE_REFRESH_MS);

    window.addEventListener("focus", onActiveFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      isMounted = false;
      clearInterval(interval);
      window.removeEventListener("focus", onActiveFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [user?.tenantId, user?.role]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === sessionId) ?? null,
    [sessionId, sessions]
  );
  const isConnected = activeSession?.status === "working";

  // AI toggle for suggested replies
  const [aiSuggest, setAiSuggest] = useState(true);

  // Contacts / Conversations
  const [contacts, setContacts] = useState<Contact[]>([]);
  const activeId = activeContactId;
  const setActiveId = setActiveContactId;
  const activeIdRef = useRef<string | null>(activeId);
  activeIdRef.current = activeId;

  // Messages & Pagination
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [skip, setSkip] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  // UI state
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "mine">("all");
  const [input, setInput] = useState("");
  const [infoOpenMobile, setInfoOpenMobile] = useState(false);
  const [newTag, setNewTag] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [mobileShowList, setMobileShowList] = useState(false);
  const [chatFilter, setChatFilter] = useState<"all"|"bot"|"human"|"unread">("all");

  // Takeover & outgoing send state
  const [takingOver, setTakingOver] = useState(false);
  const [sendingCounts, setSendingCounts] = useState<Record<string, number>>({});
  const sendingCountsRef = useRef<Record<string, number>>({});
  const isSending = Boolean(activeId && (sendingCounts[activeId] || 0) > 0);
  const [sendError, setSendError] = useState<string | null>(null);
  const [imagePreview, setImagePreview] = useState<{ base64: string; mimeType: string; name: string } | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  // Real WAHA Tester modal state
  const [isWahaTestModalOpen, setIsWahaTestModalOpen] = useState(false);
  const [wahaTestLoading, setWahaTestLoading] = useState(false);
  const [wahaTestResult, setWahaTestResult] = useState<any>(null);
  const [wahaTestForm, setWahaTestForm] = useState({
    sessionName: "Zafi-CS",
    chatId: "6281234567890",
    text: "Halo, ini pesan test simulasi WhatsApp",
    imageUrl: "https://images.unsplash.com/photo-1600585154340-be6161a56a0c?w=600&auto=format&fit=crop",
  });

  // Contact detail modal state
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [loadingProfile, setLoadingProfile] = useState(false);

  // Quota & Billing state (MAU & AI Response)
  const [quota, setQuota] = useState<{
    plan: string;
    planName: string;
    planPrice: number;
    priceLabel: string;
    mauUsed: number;
    maxMau: number;
    mauPercent: number;
    aiResponsesUsed: number;
    maxAiResponses: number;
    aiResponsesPercent: number;
    isMauExceeded: boolean;
    isAiResponsesExceeded: boolean;
  }>({
    plan: "trial",
    planName: "Free Trial",
    planPrice: 0,
    priceLabel: "Gratis",
    mauUsed: 0,
    maxMau: 10,
    mauPercent: 0,
    aiResponsesUsed: 0,
    maxAiResponses: 50,
    aiResponsesPercent: 0,
    isMauExceeded: false,
    isAiResponsesExceeded: false,
  });

  const { seen, markSeen, reset } = useMenuGuide("chatbot");

  const fetchQuota = () => {
    const fetchId =
      user?.tenantId ||
      (user?.id && !user.id.startsWith("u-") && user.role !== "superadmin"
        ? user.id
        : "demo");
    if (!fetchId) return;
    fetch(`/api/v1/tenant/clients/${fetchId}/quota`)
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        const data = res?.data || res;
        if (data && (data.plan !== undefined || data.planName)) setQuota(data);
      })
      .catch(() => {});
  };

  useEffect(() => {
    fetchQuota();
  }, [user?.tenantId, user?.id, user?.role]);

  // Fetch Conversations
  const fetchConversations = async () => {
    if (!sessionId) return;

    try {
      const tenantQuery = user?.tenantId && user.role !== 'superadmin' ? `&tenantId=${user.tenantId}` : '';
      const res = await fetch(`/api/v1/chats?instanceName=${sessionId}${tenantQuery}`);
      const data = await res.json();
      let chatsData = data;
      if (data && data.data && Array.isArray(data.data)) {
        chatsData = data.data;
      }
      if (!Array.isArray(chatsData) || chatsData.length === 0) {
        if (isDemoAccount) {
          setContacts(MOCK_CHATS);
          if (!activeId) setActiveId(MOCK_CHATS[0].id);
        } else {
          setContacts([]);
        }
        return;
      }
      const mappedContacts: Contact[] = chatsData.map((c: any) => {
        const cleanPhone = (c.contactNumber || c.contact?.phone || "")
          .replace(/@(c\.us|s\.whatsapp\.net|lid|broadcast)$/i, "")
          .replace(/^\+/, "");

        const rawName = c.contactName || c.contact?.name || "";
        const trimmed = typeof rawName === "string" ? rawName.trim() : "";
        const isIdentified =
          trimmed !== "" &&
          trimmed.toLowerCase() !== "anonim" &&
          trimmed.toLowerCase() !== "pelanggan baru" &&
          trimmed.toLowerCase() !== "pelanggan simulator" &&
          trimmed !== cleanPhone &&
          trimmed !== `+${cleanPhone}` &&
          !/^\+?\d{8,16}$/.test(trimmed);

        const cleanName = isIdentified
          ? trimmed
          : (cleanPhone ? `+${cleanPhone}` : "Pelanggan");
        const latestVisibleMsg = Array.isArray(c.messages)
          ? c.messages.find((m: any) => isVisibleChatMessage(m))
          : null;
        return {
          id: c.id,
          name: cleanName,
          phone: cleanPhone,
          contactId: c.contactId || c.contact?.id,
          metadata: c.contactMetadata || c.contact?.metadata || {},
          stage: c.status === 'OPEN' ? 'lead' : 'customer',
          tags: [],
          assignedTo: c.assignedTo?.id,
          assignedToName: c.assignedTo?.name,
          mode: c.mode || 'bot',
          unread: c.unreadCount,
          lastMessage: latestVisibleMsg?.content,
          lastMessageAt: formatContactLastMessageAt(c.lastMessageAt),
        };
      });
      setContacts((prev) => {
        const prevMap = new Map(prev.map((item) => [item.id, item]));
        return mappedContacts.map((mc) => {
          const existing = prevMap.get(mc.id);
          return {
            ...mc,
            avatar: existing?.avatar || mc.avatar,
            about: existing?.about || mc.about,
          };
        });
      });
      if (!activeId && mappedContacts.length > 0) {
         const autoId = mappedContacts.find((c) => c.unread > 0)?.id ?? mappedContacts[0].id;
         selectContact(autoId);
      }
    } catch (e) {
      console.error(e);
      if (isDemoAccount) {
        setContacts(MOCK_CHATS);
        if (!activeId) setActiveId(MOCK_CHATS[0].id);
      } else {
        setContacts([]);
      }
    }
  };

  // Fetch Messages for active chat
  const fetchMessages = async (reset = false) => {
    const requestedId = activeId;
    if (!requestedId) return;
    const currentSkip = reset ? 0 : skip;
    if (reset) setLoadingMore(true);
    
    try {
      const res = await fetch(`/api/v1/chats/${requestedId}/messages?skip=${currentSkip}&take=20`);
      const data = await res.json();
      if (activeIdRef.current !== requestedId) return;
      let msgsData = data;
      if (data && data.data && Array.isArray(data.data)) {
        msgsData = data.data;
      }
      if (!Array.isArray(msgsData) || (reset && msgsData.length === 0)) {
        if (isDemoAccount) {
          setMessages(MOCK_CHAT_MESSAGES[requestedId] || DEFAULT_MOCK_MESSAGES);
        } else {
          setMessages([]);
        }
        setHasMore(false);
        return;
      }
      const mappedMsgs: ChatMessage[] = msgsData
        .filter((m: any) => isVisibleChatMessage(m))
        .map((m: any) => {
        const meta = (m.metadata as any) || {};
        const isFollowUp = Boolean(meta.isFollowUp || meta.source === 'automated_follow_up');
        return {
          id: m.id,
          contactId: m.conversationId,
          direction: m.senderType === 'customer' ? 'in' : 'out',
          text: m.content,
          status: normalizeMessageStatus(m.status),
          timestamp: formatTime24(m.createdAt),
          createdAt: m.createdAt,
          isAI: m.senderType === 'bot' || m.senderType === 'ai',
          isFollowUp,
          senderName: m.senderType === 'agent' ? (m.sender?.name || 'Admin') : undefined,
          messageType: m.messageType?.toLowerCase(),
          mediaUrl: formatMediaUrl(meta?.localMediaUrl || meta?.mediaUrl || meta?.url),
        };
      });
      
      if (reset) {
         setMessages(mappedMsgs);
         setSkip(20);
         setHasMore(mappedMsgs.length === 20);
      } else {
         if (mappedMsgs.length > 0) {
            // Prepend older messages
            setMessages(prev => [...mappedMsgs, ...prev]);
            setSkip(s => s + 20);
            setHasMore(mappedMsgs.length === 20);
         } else {
            setHasMore(false);
         }
      }
    } catch (e) {
      console.error(e);
      if (activeIdRef.current !== requestedId) return;
      if (isDemoAccount) {
        setMessages(MOCK_CHAT_MESSAGES[requestedId] || DEFAULT_MOCK_MESSAGES);
      } else if (reset) {
        setMessages([]);
      }
      setHasMore(false);
    } finally {
      if (reset && activeIdRef.current === requestedId) setLoadingMore(false);
    }
  };

  // Initial loads and activeId change
  useEffect(() => {
    fetchConversations();
  }, [sessionId]);

  // Fetch active contact profile picture & bio
  const fetchActiveProfile = async (convId: string) => {
    if (!convId) return;
    setLoadingProfile(true);
    try {
      const res = await fetch(`/api/v1/chats/${convId}/profile`);
      if (res.ok) {
        const profile = await res.json();
        const pfp = profile?.profilePicture || null;
        const about = profile?.about || null;
        setContacts((prev) =>
          prev.map((c) =>
            c.id === convId ? { ...c, avatar: pfp || c.avatar, about: about || c.about } : c
          )
        );
      }
    } catch (e) {
      console.debug("Could not fetch contact profile:", e);
    } finally {
      setLoadingProfile(false);
    }
  };

  useEffect(() => {
    setSendError(null);
    if (activeId) {
      fetchMessages(true);
      fetchActiveProfile(activeId);
    }
  }, [activeId]);

  // Polling for real-time updates (every 5 seconds)
  useEffect(() => {
    let isEffectActive = true;
    const requestedId = activeId;
    const fetchLatest = () => {
      fetchConversations();
      if (requestedId) {
         fetch(`/api/v1/chats/${requestedId}/messages?skip=0&take=20`)
          .then(r => r.json())
          .then(data => {
            if (!isEffectActive || activeIdRef.current !== requestedId) return;
            let msgsData = data;
            if (data && data.data && Array.isArray(data.data)) {
              msgsData = data.data;
            }
            if (!Array.isArray(msgsData)) return;
            const mappedMsgs: ChatMessage[] = msgsData
              .filter((m: any) => isVisibleChatMessage(m))
              .map((m: any) => {
              const meta = (m.metadata as any) || {};
              const isFollowUp = Boolean(meta.isFollowUp || meta.source === 'automated_follow_up');
              return {
                id: m.id,
                contactId: m.conversationId,
                direction: m.senderType === 'customer' ? 'in' : 'out',
                text: m.content,
                status: normalizeMessageStatus(m.status),
                timestamp: formatTime24(m.createdAt),
                createdAt: m.createdAt,
                isAI: m.senderType === 'bot' || m.senderType === 'ai',
                isFollowUp,
                senderName: m.senderType === 'agent' ? (m.sender?.name || 'Admin') : undefined,
                messageType: m.messageType?.toLowerCase(),
                mediaUrl: formatMediaUrl(meta?.localMediaUrl || meta?.mediaUrl || meta?.url),
              };
            });
            setMessages((prev) => {
              if (skip <= 20) {
                return mappedMsgs;
              }
              const existingIds = new Set(prev.map((p) => p.id));
              const newMsgs = mappedMsgs.filter((m) => !existingIds.has(m.id));
              return [...prev, ...newMsgs];
            });
          });
      }
    };

    // SSE Live Stream Connection (Realtime instant update)
    let eventSource: EventSource | null = null;
    try {
      eventSource = new EventSource(`/api/v1/chats/stream?conversationId=${activeId}`);
      eventSource.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          if (payload?.type === 'message' && payload?.data?.message) {
            const raw = payload.data.message;
            if (raw.conversationId === activeId && isVisibleChatMessage(raw)) {
              const isBot = raw.senderType === 'bot' || raw.senderType === 'ai';
              const rawMeta = (raw.metadata as any) || {};
              const isFollowUp = Boolean(rawMeta.isFollowUp || rawMeta.source === 'automated_follow_up');
              const liveMsg: ChatMessage = {
                id: raw.id || `live-${Date.now()}`,
                contactId: raw.conversationId,
                direction: raw.senderType === 'customer' ? 'in' : 'out',
                text: raw.content || '',
                timestamp: formatTime24(raw.createdAt || Date.now()),
                createdAt: raw.createdAt || new Date().toISOString(),
                status: normalizeMessageStatus(raw.status),
                isAI: isBot,
                isFollowUp,
                senderName: raw.senderType === 'agent' ? (raw.sender?.name || 'Admin') : undefined,
                messageType: raw.messageType?.toLowerCase(),
                mediaUrl: formatMediaUrl(rawMeta?.localMediaUrl || rawMeta?.mediaUrl || rawMeta?.url),
              };
              setMessages((prev) => {
                const existingIdx = prev.findIndex((p) => p.id === liveMsg.id);
                if (existingIdx !== -1) {
                  const next = [...prev];
                  next[existingIdx] = { ...next[existingIdx], ...liveMsg };
                  return next;
                }
                return [...prev, liveMsg];
              });
            }
          }
        } catch {}
      };
    } catch {}

    // Poll only while SSE is unavailable; pause background refreshes to save mobile data and battery.
    const pollFallback = () => {
      if (document.visibilityState !== "visible" || eventSource?.readyState === 1) return;
      fetchLatest();
    };
    const interval = window.setInterval(pollFallback, 5000);
    
    // Fetch immediately when user focuses back on the tab
    const onFocus = () => fetchLatest();
    window.addEventListener("focus", onFocus);

    return () => {
      isEffectActive = false;
      clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      if (eventSource) eventSource.close();
    };
  }, [sessionId, activeId, skip]);

  const activeContact = useMemo(
    () => contacts.find((c) => c.id === activeId) ?? null,
    [contacts, activeId],
  );

  const activeMessages = messages; // Already filtered by activeId via API

  const filteredContacts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return contacts.filter((c) => {
      if (q && !c.name.toLowerCase().includes(q) && !c.phone.includes(q))
        return false;
      if (filter === "mine") return c.assignedTo === me;
      // Chat filter chips
      if (chatFilter === "bot") return c.mode !== "human";
      if (chatFilter === "human") return c.mode === "human";
      if (chatFilter === "unread") return (c.unread ?? 0) > 0;
      return true;
    });
  }, [contacts, search, filter, chatFilter, me]);

  // Stats
  const messagesToday = useMemo(
    () => messages.length, 
    [messages],
  );

  // Auto-scroll to bottom on new messages / contact switch
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (skip <= 20) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [activeMessages.length, activeId]);

  // Infinite Scroll Handler
  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const target = e.currentTarget;
    if (target.scrollTop === 0 && hasMore && !loadingMore) {
       // Save current scroll height to restore position after prepend
       const oldScrollHeight = target.scrollHeight;
       setLoadingMore(true);
       fetchMessages(false).then(() => {
         // Restore scroll position
         requestAnimationFrame(() => {
           if (scrollAreaRef.current) {
             const newScrollHeight = scrollAreaRef.current.scrollHeight;
             scrollAreaRef.current.scrollTop = newScrollHeight - oldScrollHeight;
           }
         });
         setLoadingMore(false);
       });
    }
  };

  // Selecting a contact: mark unread as 0
  function selectContact(id: string) {
    setActiveId(id);
    setMobileShowList(false);
    setContacts((prev) =>
      prev.map((c) => (c.id === id ? { ...c, unread: 0 } : c)),
    );
    fetch(`/api/v1/chats/${id}/read`, { method: "POST" }).catch(() => {});
  }

  // Simpan label hasil tinjauan marketing untuk Hot Lead (layak/tidak/sudah ditangani)
  async function handleSetLeadOutcome(
    outcome: "WORTH_CONTACTING" | "NOT_WORTH" | "HANDLED",
  ) {
    const contactId = activeContact?.contactId;
    if (!contactId || !activeId) return;
    setContacts((prev) =>
      prev.map((c) =>
        c.id === activeId
          ? {
              ...c,
              metadata: { ...(c.metadata ?? {}), leadOutcome: outcome },
            }
          : c,
      ),
    );
    try {
      await fetch(`/api/v1/contacts/${contactId}/lead-outcome`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ outcome }),
      });
    } catch {
      // silent
    }
  }

  // Toggle Takeover / Release
  async function toggleTakeover() {
    if (!activeId || !activeContact) return;
    setTakingOver(true);
    const isHuman = activeContact.mode === "human";
    const endpoint = `/api/v1/chats/${activeId}/${isHuman ? "release" : "takeover"}`;
    try {
      const res = await fetch(endpoint, { method: "POST" });
      if (res.ok) {
        setContacts((prev) =>
          prev.map((c) =>
            c.id === activeId
              ? {
                  ...c,
                  mode: isHuman ? "bot" : "human",
                  assignedToName: isHuman ? undefined : me,
                }
              : c,
          ),
        );
      } else {
        toast.error("Gagal mengubah mode percakapan");
      }
    } catch (e) {
      console.error("Gagal toggle takeover", e);
      toast.error("Gagal mengubah mode percakapan");
    } finally {
      setTakingOver(false);
    }
  }

  // Handle image selection
  function handleImageSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    processImageFile(file);
    e.target.value = "";
  }

  // Process image file (from input or clipboard)
  function processImageFile(file: File) {
    if (!file.type.startsWith("image/")) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const base64 = result.split(",")[1];
      setImagePreview({ base64, mimeType: file.type, name: file.name || "screenshot.png" });
    };
    reader.readAsDataURL(file);
  }

  // Clipboard Paste handler (for screenshots / Ctrl+V)
  function handlePaste(e: React.ClipboardEvent) {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith("image/")) {
        const file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          processImageFile(file);
          break;
        }
      }
    }
  }

  async function submitOutgoingRequest(
    targetConversationId: string,
    url: string,
    payloadBody: Record<string, any>,
    submitted: {
      text: string;
      senderName?: string;
      messageType?: string;
      mediaUrl?: string;
    },
    onCommitted: () => void,
    fallbackErrorMessage: string,
  ) {
    sendingCountsRef.current = {
      ...sendingCountsRef.current,
      [targetConversationId]: (sendingCountsRef.current[targetConversationId] || 0) + 1,
    };
    setSendingCounts((prev) => ({
      ...prev,
      [targetConversationId]: (prev[targetConversationId] || 0) + 1,
    }));
    if (activeIdRef.current === targetConversationId) {
      setSendError(null);
    }
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payloadBody),
      });
      const raw = await res.json().catch(() => null);
      const data = raw?.data ?? raw;
      const confirmed =
        data?.message && typeof data.message === "object" ? data.message : data;
      const rawStatus = String(
        confirmed?.status || data?.status || "",
      ).toUpperCase();
      const isDevGuarded = Boolean(data?.devGuarded || confirmed?.devGuarded);
      const isConfirmedStatus = CONFIRMED_OUTGOING_STATUSES.has(rawStatus);
      const isSentViaWahaUnpersisted =
        data?.sentViaWaha === true && data?.statusPersisted === false;
      const isSameActiveConv = activeIdRef.current === targetConversationId;

      if (isSentViaWahaUnpersisted) {
        const warnMsg =
          (typeof data?.message === "string" && data.message) ||
          "Pesan sudah terkirim ke WhatsApp, tetapi gagal menyimpan status ke database. Jangan kirim ulang agar tidak duplikat.";
        if (isSameActiveConv) {
          onCommitted();
          setSendError(warnMsg);
        }
        toast.warning(warnMsg);
        return;
      }

      if (
        !res.ok ||
        data?.success === false ||
        isDevGuarded ||
        !isConfirmedStatus
      ) {
        const errMsg =
          (typeof data?.message === "string" && data.message) ||
          fallbackErrorMessage;
        if (isSameActiveConv) {
          setSendError(errMsg);
        }
        toast.error(errMsg);
        return;
      }

      if (!isSameActiveConv) {
        return;
      }

      onCommitted();

      const confirmedId =
        confirmed?.id || data?.messageId || `sent-${Date.now()}`;
      const confirmedStatus = normalizeMessageStatus(rawStatus);
      const sentBubble: ChatMessage = {
        id: confirmedId,
        contactId: targetConversationId,
        direction: "out",
        text: confirmed?.content ?? submitted.text,
        status: confirmedStatus,
        timestamp: formatTime24(confirmed?.createdAt || Date.now()),
        createdAt: confirmed?.createdAt || new Date().toISOString(),
        isAI: confirmed?.senderType === "bot" || confirmed?.senderType === "ai",
        senderName: submitted.senderName,
        ...(submitted.messageType ? { messageType: submitted.messageType } : {}),
        ...(submitted.mediaUrl ? { mediaUrl: submitted.mediaUrl } : {}),
      };

      setMessages((prev) => {
        if (activeIdRef.current !== targetConversationId) return prev;
        const existingIdx = prev.findIndex((m) => m.id === sentBubble.id);
        if (existingIdx !== -1) {
          const next = [...prev];
          next[existingIdx] = { ...next[existingIdx], ...sentBubble };
          return next;
        }
        return [...prev, sentBubble];
      });
    } catch {
      if (activeIdRef.current === targetConversationId) {
        setSendError(fallbackErrorMessage);
      }
      toast.error(fallbackErrorMessage);
    } finally {
      const nextRef = { ...sendingCountsRef.current };
      const remainingRef = (nextRef[targetConversationId] || 0) - 1;
      if (remainingRef <= 0) {
        delete nextRef[targetConversationId];
      } else {
        nextRef[targetConversationId] = remainingRef;
      }
      sendingCountsRef.current = nextRef;

      setSendingCounts((prev) => {
        const next = { ...prev };
        const remaining = (next[targetConversationId] || 0) - 1;
        if (remaining <= 0) {
          delete next[targetConversationId];
        } else {
          next[targetConversationId] = remaining;
        }
        return next;
      });
    }
  }

  // Send a message (text and/or image)
  async function sendMessage(text: string) {
    const trimmed = text.trim();
    const targetConversationId = activeId;
    if (
      (!trimmed && !imagePreview) ||
      !targetConversationId ||
      !sessionId ||
      !activeContact ||
      (sendingCountsRef.current[targetConversationId] || 0) > 0
    ) {
      return;
    }

    const isHuman = activeContact.mode === "human";

    if (imagePreview) {
      const currentPreview = imagePreview;
      await submitOutgoingRequest(
        targetConversationId,
        `/api/v1/chats/${targetConversationId}/send-image`,
        {
          base64: currentPreview.base64,
          mimeType: currentPreview.mimeType,
          caption: trimmed || undefined,
        },
        {
          text: trimmed,
          senderName: me,
          messageType: "image",
          mediaUrl: `data:${currentPreview.mimeType};base64,${currentPreview.base64}`,
        },
        () => {
          setImagePreview(null);
          setInput("");
        },
        "Gagal mengirim gambar ke WhatsApp",
      );
      return;
    }

    const url = isHuman
      ? `/api/v1/chats/${targetConversationId}/send`
      : `/api/v1/waha/instances/${sessionId}/send`;
    const payloadBody = isHuman
      ? { text: trimmed }
      : { chatId: activeContact.phone, text: trimmed };

    await submitOutgoingRequest(
      targetConversationId,
      url,
      payloadBody,
      {
        text: trimmed,
        senderName: isHuman ? me : undefined,
      },
      () => {
        setInput("");
      },
      "Gagal mengirim pesan ke WhatsApp",
    );
  }

  // Trigger Real WAHA Send Test
  async function triggerRealWahaTest() {
    setWahaTestLoading(true);
    setWahaTestResult(null);
    try {
      const res = await fetch('/api/v1/chats/test-real-waha', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionName: wahaTestForm.sessionName,
          chatId: wahaTestForm.chatId,
          text: wahaTestForm.text,
          imageUrl: wahaTestForm.imageUrl || undefined,
        }),
      });
      const data = await res.json();
      setWahaTestResult(data.data || data);
    } catch (e: any) {
      setWahaTestResult({ sendSuccess: false, error: e.message });
    } finally {
      setWahaTestLoading(false);
    }
  }

  function handleStageChange(stage: Stage) {
    if (!activeId) return;
    setContacts((prev) =>
      prev.map((c) => (c.id === activeId ? { ...c, stage } : c)),
    );
  }

  function handleRemoveTag(tag: string) {
    if (!activeId) return;
    setContacts((prev) =>
      prev.map((c) =>
        c.id === activeId
          ? { ...c, tags: c.tags.filter((t) => t !== tag) }
          : c,
      ),
    );
  }

  function handleAddTag() {
    if (!activeId || !newTag.trim()) return;
    const t = newTag.trim();
    setContacts((prev) =>
      prev.map((c) =>
        c.id === activeId && !c.tags.includes(t)
          ? { ...c, tags: [...c.tags, t] }
          : c,
      ),
    );
    setNewTag("");
  }

  // Suggested AI reply shown as chip when "AI Saran" is on
  const suggestion = useMemo(() => {
    if (!aiSuggest) return null;
    return AI_SUGGESTIONS[Math.floor(Math.random() * AI_SUGGESTIONS.length)];
  }, [aiSuggest, activeId, activeMessages.length]);

  const infoPanel = activeContact ? (
    <ContactInfoPanel
      contact={activeContact}
      onStageChange={handleStageChange}
      onRemoveTag={handleRemoveTag}
      onAddTag={handleAddTag}
      newTag={newTag}
      setNewTag={setNewTag}
      notes={notes[activeContact.id] ?? ""}
      setNotes={(v) =>
        setNotes((prev) => ({ ...prev, [activeContact.id]: v }))
      }
    />
  ) : null;

  return (
    <div className="flex flex-col flex-1 h-full min-h-0 gap-1.5">
      {/* ===== Top Session Selector Bar (Single Streamlined Row) ===== */}
      <div data-motion="toolbar" className={cn(
        "flex items-center justify-between gap-2 px-3 py-1.5 bg-card border rounded-xl shadow-2xs shrink-0",
        !mobileShowList && activeId ? "hidden md:flex" : "flex"
      )}>
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <div className="h-6 w-6 rounded-md bg-emerald-600 text-white grid place-items-center shrink-0">
            <MessageCircle className="h-3.5 w-3.5" />
          </div>
          {sessions.length === 1 ? (
            // ponytail: jika hanya 1 sesi, tampilkan langsung nama sesi tanpa dropdown
            <div className="flex items-center gap-2 px-2.5 py-1 bg-muted/60 border rounded-lg text-xs">
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  sessions[0].status === "working"
                    ? "bg-emerald-500"
                    : sessions[0].status === "starting"
                      ? "bg-amber-500"
                      : "bg-rose-500",
                )}
              />
              <span className="text-xs font-semibold text-foreground">{sessions[0].name}</span>
            </div>
          ) : (
            <Select value={sessionId} onValueChange={setSessionId}>
              <SelectTrigger className="w-[180px] sm:w-[220px] h-7 text-xs bg-muted/50 border-0 gap-1.5">
                <SelectValue placeholder="Pilih sesi WhatsApp" />
              </SelectTrigger>
              <SelectContent>
                {sessions.length === 0 && <SelectItem value="none" disabled>Tidak ada sesi aktif</SelectItem>}
                {sessions.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          "h-2 w-2 rounded-full",
                          s.status === "working"
                            ? "bg-emerald-500"
                            : s.status === "starting"
                              ? "bg-amber-500"
                              : "bg-rose-500",
                        )}
                      />
                      <span className="text-xs font-medium">{s.name}</span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] text-muted-foreground hidden lg:inline pr-1">
            <strong className="text-foreground">{contacts.length}</strong> kontak · <strong className="text-foreground">{messagesToday}</strong> pesan
          </span>
          {isConnected ? (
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
          <button
            type="button"
            onClick={reset}
            title="Buka Panduan Bot WhatsApp"
            aria-label="Buka panduan bot whatsapp"
            className="text-muted-foreground hover:text-emerald-600 p-1 rounded-md transition-colors"
          >
            <HelpCircle className="h-4 w-4" />
          </button>
        </div>
      </div>

      {!seen && (
        <MenuGuideBanner
          title="Pusat Percakapan WhatsApp"
          description="Semua chat WhatsApp pelanggan masuk ke sini. Bot AI otomatis membalas pertanyaan pelanggan 24/7 kecuali Anda mengambil alih percakapan (mode Admin)."
          actionLabel="Hubungkan WhatsApp"
          onAction={() => setView("settings")}
          onClose={markSeen}
          className="mb-1 shrink-0 p-2 sm:p-4"
          descriptionClassName="line-clamp-2 sm:line-clamp-none"
          mobileTouchTargets
        />
      )}

      {/* ===== Main 3-column ===== */}
      <div data-motion="group" className="flex-1 flex gap-2 min-h-0">
        {/* ----- Left: contact list ----- */}
        <Card
          className={cn(
            "w-full md:w-72 shrink-0 flex flex-col min-h-0 overflow-hidden",
            // On mobile hide when a conversation is shown
            mobileShowList || !activeId ? "flex" : "hidden md:flex",
          )}
        >
          <div className="p-2.5 space-y-2 border-b">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari nama atau nomor…"
                className="pl-8 h-11 sm:h-8 text-base md:text-sm"
              />
            </div>

            {/* Chat filter chips */}
            <div className="flex gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
              {([
                { key: "all", label: "Semua" },
                { key: "bot", label: "Bot Aktif" },
                { key: "human", label: "Admin" },
                { key: "unread", label: "Belum Dibaca" },
              ] as const).map((f) => (
                <button
                  key={f.key}
                  onClick={() => setChatFilter(f.key)}
                  className={cn(
                    "inline-flex min-h-11 sm:min-h-7 shrink-0 items-center justify-center rounded-full px-2.5 py-1 text-[11px] font-medium border transition-colors",
                    chatFilter === f.key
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
            <div className="px-2 py-1 space-y-0.5">
              {filteredContacts.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center p-6 space-y-2.5">
                  <div className="h-10 w-10 rounded-xl bg-muted/80 grid place-items-center text-muted-foreground">
                    <MessageCircle className="h-5 w-5" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-foreground">Belum Ada Kontak</p>
                    <p className="text-[11px] text-muted-foreground leading-relaxed max-w-[190px]">
                      Pesan masuk dari WhatsApp akan muncul otomatis di sini.
                    </p>
                  </div>
                </div>
              ) : (
                filteredContacts.map((c) => (
                  <ContactListItem
                    key={c.id}
                    contact={c}
                    active={c.id === activeId}
                    onClick={() => selectContact(c.id)}
                  />
                ))
              )}
            </div>
          </ScrollArea>
        </Card>

        {/* ----- Middle: conversation ----- */}
        <Card
          className={cn(
            "flex-1 flex flex-col min-w-0",
            // On mobile, hide list-side and show conversation only when a contact is active
            !mobileShowList && activeId ? "flex" : "hidden md:flex",
          )}
        >
          {!sessionId ? (
            <div className="flex-1 grid place-items-center p-6 bg-muted/20">
              <div className="text-center max-w-sm">
                <div className="h-16 w-16 rounded-2xl bg-slate-100 dark:bg-slate-900 grid place-items-center mx-auto mb-4">
                  <MessageCircle className="h-8 w-8 text-slate-500" />
                </div>
                <h3 className="font-semibold text-lg">Pilih Sesi WhatsApp</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  Silakan pilih sesi (nomor WhatsApp) di menu atas untuk mulai memantau obrolan dari nomor terkait.
                </p>
              </div>
            </div>
          ) : activeContact ? (
            <>
              {/* Conversation header - Spacious & Clean */}
              <div className="flex items-center justify-between px-3 h-13 border-b shrink-0 bg-background/95">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="md:hidden h-11 w-11 shrink-0 -ml-1 text-muted-foreground hover:text-foreground"
                    onClick={() => setMobileShowList(true)}
                    aria-label="Kembali ke daftar percakapan"
                  >
                    <ChevronLeft className="h-5 w-5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setProfileModalOpen(true)}
                    aria-label={`Buka profil WhatsApp ${activeContact.name}`}
                    className="h-11 min-w-0 flex-1 justify-start gap-2.5 rounded-md p-0 text-left text-foreground hover:bg-transparent hover:opacity-85 transition-opacity"
                    title="Klik untuk melihat detail profil WhatsApp"
                  >
                    <div className="relative shrink-0">
                      <Avatar className="h-9 w-9 ring-1 ring-border">
                        {activeContact.avatar && (
                          <AvatarImage src={activeContact.avatar} alt={activeContact.name} className="object-cover" />
                        )}
                        <AvatarFallback className="text-xs font-semibold bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300">
                          {initials(activeContact.name)}
                        </AvatarFallback>
                      </Avatar>
                      <span className={cn(
                        "absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-background",
                        activeContact.mode === "human" ? "bg-blue-500" : "bg-emerald-500"
                      )} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="font-semibold text-xs text-foreground truncate leading-tight">
                          {activeContact.name}
                        </p>
                        {activeContact.metadata?.leadScore === "HOT" && (
                          <span
                            title={`Hot Lead: ${activeContact.metadata?.hotTriggerReason || "Minat kuat"}`}
                            className="inline-flex items-center justify-center rounded-full bg-red-100 dark:bg-red-950/60 p-0.5 text-red-600 dark:text-red-400 shrink-0"
                          >
                            <Flame className="h-3 w-3" />
                          </span>
                        )}
                        <Badge
                          variant="secondary"
                          className={cn(
                            "text-[9px] px-1.5 py-0 h-4 font-normal hidden sm:inline-flex",
                            STAGE_META[activeContact.stage].badge,
                          )}
                        >
                          {STAGE_META[activeContact.stage].label}
                        </Badge>
                      </div>
                      <p className="text-[11px] text-muted-foreground leading-tight truncate">
                        +{activeContact.phone}
                      </p>
                    </div>
                  </Button>
                </div>

                {/* Right Header Actions */}
                <div className="flex items-center gap-2 shrink-0">
                  {/* Takeover Toggle Pill */}
                  <Button
                    variant={activeContact.mode === "human" ? "default" : "outline"}
                    size="sm"
                    className={cn(
                      "h-11 min-h-11 sm:h-8 sm:min-h-8 px-2.5 text-xs gap-1.5 font-medium shadow-2xs rounded-lg transition-all",
                      activeContact.mode === "human"
                        ? "bg-blue-600 hover:bg-blue-700 text-white border-blue-600"
                        : "border-emerald-600/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                    )}
                    onClick={toggleTakeover}
                    disabled={takingOver}
                    title={activeContact.mode === "human" ? "Klik untuk mengembalikan ke Bot AI" : "Klik untuk mengambil alih chat manual"}
                  >
                    {activeContact.mode === "human" ? (
                      <>
                        <UserCheck className="h-3.5 w-3.5" />
                        <span>Mode Manual</span>
                      </>
                    ) : (
                      <>
                        <Bot className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>Bot AI</span>
                      </>
                    )}
                  </Button>

                  {/* Info button */}
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-11 w-11 shrink-0 text-muted-foreground hover:text-foreground rounded-lg sm:h-8 sm:w-8"
                    onClick={() => setInfoOpenMobile(true)}
                    aria-label="Info kontak"
                  >
                    <Info className="h-4 w-4" />
                  </Button>
                </div>
              </div>

              {activeContact.metadata?.leadScore === "HOT" && (
                <div className="flex flex-wrap items-center gap-2 border-b border-red-200/60 bg-red-50/70 px-4 py-1.5 shrink-0 dark:border-red-900/40 dark:bg-red-950/20">
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700 dark:text-red-300 shrink-0">
                    <Flame className="h-3.5 w-3.5" />
                    Hot Lead
                  </span>
                  <span className="min-w-0 truncate text-[11px] text-red-700/80 dark:text-red-300/80">
                    {activeContact.metadata?.hotTriggerReason || "Minat kuat"}
                    {" · "}
                    {Number(activeContact.metadata?.messageCount) || 0} pesan
                  </span>
                  <div className="ml-auto flex items-center gap-1">
                    {([
                      { key: "WORTH_CONTACTING", label: "Layak dihubungi", active: "bg-emerald-600 text-white border-emerald-600" },
                      { key: "NOT_WORTH", label: "Tidak layak", active: "bg-rose-600 text-white border-rose-600" },
                      { key: "HANDLED", label: "Sudah ditangani", active: "bg-blue-600 text-white border-blue-600" },
                    ] as const).map((o) => (
                      <button
                        key={o.key}
                        type="button"
                        onClick={() => handleSetLeadOutcome(o.key)}
                        className={cn(
                          "rounded px-1.5 py-0.5 text-[10px] font-medium border transition-colors",
                          activeContact.metadata?.leadOutcome === o.key
                            ? o.active
                            : "bg-background/70 text-muted-foreground border-border hover:bg-muted"
                        )}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Messages */}
              <div className="flex-1 min-h-0 bg-muted/30 relative">
                <ScrollArea className="h-full" ref={scrollAreaRef} onScrollCapture={handleScroll}>
                  <div
                    className="p-4 min-h-full"
                    style={{
                      backgroundImage:
                        "radial-gradient(circle at 1px 1px, hsl(var(--muted-foreground) / 0.08) 1px, transparent 0)",
                      backgroundSize: "20px 20px",
                    }}
                  >
                    {loadingMore && (
                      <div className="text-center text-xs text-muted-foreground py-2">
                        Memuat pesan lama...
                      </div>
                    )}
                    {activeMessages.length === 0 ? (
                      <div className="h-full grid place-items-center text-center text-sm text-muted-foreground py-20">
                        <div>
                          <MessageCircle className="h-8 w-8 mx-auto mb-2 opacity-50" />
                          Belum ada pesan. Mulai percakapan di bawah.
                        </div>
                      </div>
                    ) : (
                      activeMessages.map((m, idx) => {
                        const dateKey = getMessageDateKey(m);
                        const prevDateKey = idx > 0 ? getMessageDateKey(activeMessages[idx - 1]) : null;
                        const showDateBadge = idx === 0 || dateKey !== prevDateKey;
                        const dateLabel = formatChatDateBadge(dateKey);

                        return (
                          <Fragment key={m.id}>
                            {showDateBadge && dateLabel && (
                              <div className="flex justify-center my-3 select-none">
                                <span className="px-3 py-1 rounded-lg text-[11px] font-medium bg-muted/90 dark:bg-zinc-800/90 text-muted-foreground border border-border/40 shadow-xs">
                                  {dateLabel}
                                </span>
                              </div>
                            )}
                            <MessageBubble
                              msg={m}
                              contactName={activeContact.name}
                            />
                          </Fragment>
                        );
                      })
                    )}
                    <div ref={bottomRef} />
                  </div>
                </ScrollArea>
              </div>

              {/* Chat Input Area - Mobile-friendly */}
              <div className="px-3 py-1.5 border-t bg-background shrink-0 flex flex-col gap-1.5 relative">
                {sendError && (
                  <div
                    role="alert"
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{sendError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSendError(null)}
                      aria-label="Tutup error kirim"
                      className="shrink-0 p-0.5 rounded hover:bg-rose-200/50 dark:hover:bg-rose-900/50"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}
                {imagePreview && (
                  <div className="flex items-center gap-2 p-1 rounded-lg bg-muted/40 border text-xs">
                    <ImageIcon className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    <span className="truncate flex-1 font-medium">{imagePreview.name}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-4 w-4"
                      onClick={() => setImagePreview(null)}
                      disabled={isSending}
                    >
                      <X className="h-3 w-3" />
                    </Button>
                  </div>
                )}
                <div className="flex items-end gap-1.5 w-full">
                  <input
                    type="file"
                    ref={imageInputRef}
                    accept="image/*"
                    className="hidden"
                    onChange={handleImageSelect}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-11 w-11 shrink-0 text-muted-foreground hover:text-foreground"
                    onClick={() => imageInputRef.current?.click()}
                    disabled={isSending}
                    aria-label="Tambahkan gambar"
                    title="Kirim gambar"
                  >
                    <ImageIcon className="h-4.5 w-4.5" />
                  </Button>
                  <Textarea
                    rows={1}
                    value={input}
                    onChange={(e) => {
                      setInput(e.target.value);
                      if (sendError) setSendError(null);
                    }}
                    onPaste={handlePaste}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        sendMessage(input);
                      }
                    }}
                    disabled={isSending}
                    enterKeyHint="send"
                    aria-label="Pesan untuk pelanggan"
                    placeholder={
                      isSending
                        ? "Mengirim pesan ke WhatsApp..."
                        : "Tulis pesan atau tempel gambar..."
                    }
                    className="min-h-11 max-h-24 resize-none overflow-y-auto px-3 py-2 text-base leading-5 md:text-sm"
                  />
                  <Button
                    type="button"
                    size="icon"
                    className={cn(
                      "h-11 w-11 shrink-0 text-white rounded-lg",
                      activeContact.mode === "human"
                        ? "bg-blue-600 hover:bg-blue-700"
                        : "bg-emerald-600 hover:bg-emerald-700",
                    )}
                    onClick={() => sendMessage(input)}
                    disabled={isSending || (!input.trim() && !imagePreview)}
                    aria-label="Kirim pesan"
                    title="Kirim pesan"
                  >
                    {isSending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Send className="h-4 w-4" />
                    )}
                  </Button>
                </div>
              </div>
            </>
          ) : (
            // Empty state
            <div className="flex-1 grid place-items-center p-6 bg-muted/20">
              <div className="text-center max-w-sm">
                <div className="h-16 w-16 rounded-2xl bg-emerald-100 dark:bg-emerald-950/40 grid place-items-center mx-auto mb-4">
                  <MessageCircle className="h-8 w-8 text-emerald-600" />
                </div>
                <h3 className="font-semibold text-lg">Pilih percakapan untuk mulai</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  Pilih kontak dari daftar di kiri untuk melihat dan membalas
                  pesan WhatsApp. Aktifkan mode AI agar chatbot merespons otomatis.
                </p>
                <div className="flex items-center justify-center gap-2 mt-4 text-xs text-muted-foreground">
                  <UserCheck className="h-4 w-4 text-emerald-600" />
                  {contacts.length} kontak terhubung
                </div>
              </div>
            </div>
          )}
        </Card>

      </div>

      

      {/* ----- Mobile info sheet ----- */}
      <Sheet open={infoOpenMobile} onOpenChange={setInfoOpenMobile}>
        <SheetContent side="right" className="w-full sm:max-w-sm p-0">
          <SheetHeader className="px-4 pt-4 pb-2">
            <SheetTitle className="text-sm">Detail Kontak</SheetTitle>
          </SheetHeader>
          {activeContact && infoPanel}
        </SheetContent>
      </Sheet>

      {/* ----- Real WAHA Tester Modal ----- */}
      <Dialog open={isWahaTestModalOpen} onOpenChange={setIsWahaTestModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Zap className="h-5 w-5 text-emerald-600" />
              Test Pengiriman WhatsApp (Kirim Text &amp; Gambar)
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <p className="text-muted-foreground text-[11px]">
              Kirim langsung ke server gateway WhatsApp untuk memverifikasi apakah sesi aktif dan pesan/gambar berhasil dikirim.
            </p>
            <div>
              <Label className="font-medium">Nama Sesi WhatsApp</Label>
              <Input
                value={wahaTestForm.sessionName}
                onChange={(e) => setWahaTestForm({ ...wahaTestForm, sessionName: e.target.value })}
                placeholder="Zafi-CS"
                className="h-8 mt-1 font-mono"
              />
            </div>
            <div>
              <Label className="font-medium">Nomor WhatsApp Tujuan</Label>
              <Input
                value={wahaTestForm.chatId}
                onChange={(e) => setWahaTestForm({ ...wahaTestForm, chatId: e.target.value })}
                placeholder="6281234567890"
                className="h-8 mt-1 font-mono"
              />
            </div>
            <div>
              <Label className="font-medium">Teks Pesan</Label>
              <Input
                value={wahaTestForm.text}
                onChange={(e) => setWahaTestForm({ ...wahaTestForm, text: e.target.value })}
                className="h-8 mt-1"
              />
            </div>
            <div>
              <Label className="font-medium">URL Gambar (Opsional)</Label>
              <Input
                value={wahaTestForm.imageUrl}
                onChange={(e) => setWahaTestForm({ ...wahaTestForm, imageUrl: e.target.value })}
                placeholder="https://..."
                className="h-8 mt-1"
              />
            </div>

            {/* Hasil Eksekusi Test */}
            {wahaTestResult && (
              <div className={cn(
                "p-3 rounded-lg border text-xs font-mono space-y-1 mt-2",
                wahaTestResult.sendSuccess
                  ? "bg-emerald-50 border-emerald-200 text-emerald-900 dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-200"
                  : "bg-rose-50 border-rose-200 text-rose-900 dark:bg-rose-950/30 dark:border-rose-800 dark:text-rose-200"
              )}>
                <div className="flex items-center gap-1.5 font-bold">
                  {wahaTestResult.sendSuccess ? (
                    <>
                      <Check className="h-4 w-4 text-emerald-600" />
                      <span>Berhasil Dikirim ke Gateway WhatsApp</span>
                    </>
                  ) : (
                    <>
                      <X className="h-4 w-4 text-rose-600" />
                      <span>Gagal Dikirim ke Gateway WhatsApp</span>
                    </>
                  )}
                </div>
                <div className="text-[10px] space-y-0.5">
                  <p>Status Sesi: {wahaTestResult.wahaSessionStatus}</p>
                  <p>Target: {wahaTestResult.targetChatId}</p>
                  {wahaTestResult.error && (
                    <p className="text-rose-600 dark:text-rose-400 font-sans">
                      Error: {typeof wahaTestResult.error === 'object' ? JSON.stringify(wahaTestResult.error) : wahaTestResult.error}
                    </p>
                  )}
                  {wahaTestResult.response && (
                    <p className="opacity-80 truncate">
                      Respon: {JSON.stringify(wahaTestResult.response)}
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setIsWahaTestModalOpen(false)}>
              Tutup
            </Button>
            <Button
              size="sm"
              onClick={triggerRealWahaTest}
              disabled={wahaTestLoading}
              className="bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5"
            >
              {wahaTestLoading ? "Mengirim..." : "Kirim Test Pesan"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ----- Contact Profile & Bio Modal ----- */}
      <Dialog open={profileModalOpen} onOpenChange={setProfileModalOpen}>
        <DialogContent className="max-w-sm sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-center font-bold text-base">
              Detail Profil WhatsApp
            </DialogTitle>
          </DialogHeader>

          {activeContact && (
            <div className="flex flex-col items-center text-center space-y-4 py-2">
              <div className="relative">
                <Avatar className="h-24 w-24 border-2 border-emerald-500 shadow-md">
                  {activeContact.avatar && (
                    <AvatarImage
                      src={activeContact.avatar}
                      alt={activeContact.name}
                      className="object-cover"
                    />
                  )}
                  <AvatarFallback className="text-2xl font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                    {initials(activeContact.name)}
                  </AvatarFallback>
                </Avatar>
              </div>

              <div className="space-y-1 w-full">
                <h3 className="font-semibold text-base text-foreground">
                  {activeContact.name}
                </h3>
                <p className="text-xs text-muted-foreground font-mono">
                  +{activeContact.phone}
                </p>
                <div className="flex justify-center gap-1.5 pt-1">
                  <Badge
                    variant="secondary"
                    className={cn("text-[10px]", STAGE_META[activeContact.stage].badge)}
                  >
                    {STAGE_META[activeContact.stage].label}
                  </Badge>
                  {activeContact.mode === "human" ? (
                    <Badge variant="outline" className="text-[10px] text-blue-600 border-blue-300">
                      Ditangani Admin
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-[10px] text-emerald-600 border-emerald-300">
                      Bot Aktif
                    </Badge>
                  )}
                </div>
              </div>

              {/* Bio / About Box */}
              <div className="w-full bg-muted/40 rounded-xl p-3 border text-left space-y-1">
                <Label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  Info / Bio WhatsApp
                </Label>
                {loadingProfile ? (
                  <p className="text-xs text-muted-foreground italic">Mengambil info dari WhatsApp...</p>
                ) : activeContact.about ? (
                  <p className="text-xs text-foreground font-medium whitespace-pre-wrap">
                    &ldquo;{activeContact.about}&rdquo;
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground italic">
                    (Tidak ada status bio / disembunyikan privasi kontak)
                  </p>
                )}
              </div>

              <div className="flex gap-2 w-full pt-1">
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-1 text-xs"
                  onClick={() => {
                    navigator.clipboard.writeText(`+${activeContact.phone}`);
                  }}
                >
                  Salin Nomor
                </Button>
                <Button
                  size="sm"
                  className="flex-1 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                  onClick={() => {
                    window.open(`https://wa.me/${activeContact.phone}`, "_blank");
                  }}
                >
                  Buka di WhatsApp
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
