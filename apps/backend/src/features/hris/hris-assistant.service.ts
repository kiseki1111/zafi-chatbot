import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type OpenAI from 'openai';
import { Observable, Subject, merge, timer } from 'rxjs';
import { filter, map } from 'rxjs/operators';
import { OPENAI_CLIENT, OPENAI_MODEL } from '../../core/openai/openai.module';
import { PrismaService } from '../../core/prisma/prisma.service';
import { isTrialExpired } from '../web-dashboard/tenant/tenant.service';
import { HrisService } from './hris.service';
import { isHrOrManagerRole, normalizeAssistantPhone } from './hris-whitelist.service';

export interface HrisAssistantToolCall {
  name: string;
  params: Record<string, any>;
  result: any;
  status: 'SUCCESS' | 'ERROR';
}

export interface HrisAssistantReply {
  handled: boolean;
  reply?: string;
  toolsUsed?: string[];
  toolCalls?: HrisAssistantToolCall[];
  blockedByWhitelist?: boolean;
  reason?: string;
  userMessageId?: string;
  botMessageId?: string;
  deferredBotPersist?: boolean;
  deferredUserText?: string;
  employee?: {
    nik: string;
    name: string;
    department: string;
    position: string;
    isHrOrManager: boolean;
  };
}

export interface AssistantStreamEvent {
  type: 'message' | 'reset' | 'typing';
  data: {
    tenantId: string;
    phone: string;
    isTyping?: boolean;
    message?: {
      id: string;
      phone: string;
      sender: 'user' | 'bot' | 'admin' | 'system';
      content: string;
      messageType?: string;
      mediaUrl?: string | null;
      toolCalls?: HrisAssistantToolCall[] | null;
      source: string;
      createdAt: string;
    };
  };
}

interface EmployeeIdentity {
  nik: string;
  name: string;
  department: string;
  position: string;
  isHrOrManager: boolean;
}

interface MemoryEntry {
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  expiresAt: number;
}

const MEMORY_TTL_MS = 30 * 60 * 1000;
const MEMORY_MAX_MESSAGES = 6;
const MEMORY_MAX_ENTRIES = 500;
const MAX_TOOL_ROUNDS = 4;
const DEFAULT_DAILY_QUOTA = 200;

/**
 * Asisten HRD per-tenant (Arsitektur Opsi B: AI di Chatbot, HRIS hanya menyediakan endpoint).
 * Setiap tenant memakai session WAHA sendiri (`asisten-<tenantShort>`), identitas karyawan
 * diverifikasi dari nomor WhatsApp via HrisService.lookupKaryawan(tenantId, phone), dan seluruh
 * query data HRIS otomatis terisolasi ke instance HRIS milik tenant tersebut lewat SSO Console.
 */
@Injectable()
export class HrisAssistantService {
  private readonly logger = new Logger(HrisAssistantService.name);
  private readonly memory = new Map<string, MemoryEntry>();
  private readonly events$ = new Subject<AssistantStreamEvent>();

  constructor(
    private readonly hrisService: HrisService,
    @Optional() @Inject(OPENAI_CLIENT) private readonly openai: OpenAI | null = null,
    @Optional() @Inject(OPENAI_MODEL) private readonly model: string = 'gpt-4o-mini',
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  /** Subscribe ke SSE stream pesan Chat Asisten, terisolasi per tenantId (+ keepalive ping 25s). */
  subscribeStream(tenantId: string | null, phone?: string): Observable<MessageEvent> {
    const canonicalFilter = phone ? this.canonicalPhone(phone) : '';
    const stream$ = this.events$.asObservable().pipe(
      filter((e) => {
        if (!tenantId || e.data.tenantId !== tenantId) return false;
        if (canonicalFilter && e.data.phone !== canonicalFilter) return false;
        return true;
      }),
      map((e) => ({ data: e }) as MessageEvent),
    );
    // ponytail: timer(0, 15_000) langsung flush HTTP 200 header di 0ms (SseStream menunda header sampai emit pertama)
    // + keepalive tiap 15 detik agar Cloudflare/Traefik tidak memutus koneksi SSE
    const heartbeat$ = timer(0, 15_000).pipe(
      map(() => ({ data: { type: 'ping' } }) as MessageEvent),
    );
    return merge(stream$, heartbeat$);
  }

  async getMessages(tenantId: string | null, phone: string, take = 50) {
    if (!tenantId || !phone || !this.prisma?.hrisAssistantMessage) {
      return [];
    }
    const canonical = this.canonicalPhone(phone);
    if (!canonical) return [];

    const rows = await this.prisma.hrisAssistantMessage.findMany({
      where: { tenantId, phone: canonical },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(Number(take) || 50, 1), 200),
    });

    return rows.reverse().map((r) => ({
      id: r.id,
      phone: r.phone,
      sender: r.sender as 'user' | 'bot' | 'admin' | 'system',
      content: r.content,
      messageType: (r as any).messageType || 'text',
      mediaUrl: (r as any).mediaUrl ?? null,
      toolCalls: Array.isArray(r.toolCalls) ? (r.toolCalls as unknown as HrisAssistantToolCall[]) : null,
      source: r.source,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  private async persistAndEmit(
    tenantId: string,
    phone: string,
    sender: 'user' | 'bot' | 'admin' | 'system',
    content: string,
    source: string,
    toolCalls?: HrisAssistantToolCall[],
    media?: { messageType?: string; mediaUrl?: string | null },
  ): Promise<{ id?: string; createdAt?: string; statusPersisted: boolean }> {
    const canonical = this.canonicalPhone(phone) || phone;
    const messageType = media?.messageType || 'text';
    const mediaUrl = media?.mediaUrl ?? null;

    if (!this.prisma?.hrisAssistantMessage) {
      return { statusPersisted: false };
    }

    let saved: any;
    try {
      saved = await this.prisma.hrisAssistantMessage.create({
        data: {
          tenantId,
          phone: canonical,
          sender,
          content,
          messageType,
          mediaUrl,
          source,
          ...(toolCalls && toolCalls.length > 0 ? { toolCalls: toolCalls as any } : {}),
        },
      });
    } catch (err: any) {
      this.logger.error(
        `[HrisAssistant] Gagal simpan pesan ke DB (tenant=${tenantId} phone=${canonical} sender=${sender}): ${err?.message || err}`,
      );
      return { statusPersisted: false };
    }

    const id = saved.id;
    const createdAt = saved.createdAt.toISOString();

    this.events$.next({
      type: 'message',
      data: {
        tenantId,
        phone: canonical,
        message: {
          id,
          phone: canonical,
          sender,
          content,
          messageType,
          mediaUrl,
          toolCalls: toolCalls && toolCalls.length > 0 ? toolCalls : null,
          source,
          createdAt,
        },
      },
    });

    return { id, createdAt, statusPersisted: true };
  }

  /** Catat pesan manual yang dikirim Admin dari dashboard ke WhatsApp karyawan. */
  async recordAdminMessage(tenantId: string, phone: string, text: string) {
    const res = await this.persistAndEmit(
      tenantId,
      phone,
      'admin',
      text,
      'dashboard',
    );
    return {
      ...(res.id ? { id: res.id } : {}),
      phone: this.canonicalPhone(phone) || phone,
      content: text,
      statusPersisted: res.statusPersisted,
    };
  }

  /** Catat dan pancarkan balasan otomatis bot Asisten setelah pengiriman WAHA berhasil. */
  async recordBotReply(
    tenantId: string,
    phone: string,
    reply: string,
    source: 'whatsapp' | 'dashboard' = 'whatsapp',
    toolCalls?: HrisAssistantToolCall[],
    userText?: string,
  ) {
    const canonical = this.canonicalPhone(phone) || phone;
    const memKey = `${tenantId}:${canonical}`;
    const history = this.getHistory(memKey);
    const lastMsg = history[history.length - 1];
    const needsUserTurn =
      Boolean(userText) &&
      !(lastMsg?.role === 'user' && lastMsg?.content === userText);
    this.saveHistory(memKey, [
      ...history,
      ...(needsUserTurn && userText
        ? [{ role: 'user' as const, content: userText }]
        : []),
      { role: 'assistant', content: reply },
    ]);

    const res = await this.persistAndEmit(
      tenantId,
      phone,
      'bot',
      reply,
      source,
      toolCalls,
    );
    return {
      ...(res.id ? { id: res.id } : {}),
      phone: canonical,
      content: reply,
      statusPersisted: res.statusPersisted,
    };
  }

  /** Pancarkan status mengetik (typing) ke stream SSE dashboard. */
  emitTyping(tenantId: string, phone: string, isTyping: boolean): void {
    const canonical = this.canonicalPhone(phone) || phone;
    this.events$.next({
      type: 'typing',
      data: { tenantId, phone: canonical, isTyping },
    });
  }

  // ponytail: satu helper untuk mengecek whitelist agar tidak duplikat di 3 metode
  private async findWhitelistedContact(
    tenantId: string,
    rawPhone: string,
  ): Promise<{ id: string; phone: string; name: string; nik: string | null; enabled: boolean } | null> {
    if (!this.prisma?.hrisAssistantContact) return null;
    const phone = this.normalizePhone(rawPhone);
    const canonical = this.canonicalPhone(rawPhone);
    if (!canonical) return null;
    const candidates = Array.from(
      new Set(
        [
          phone,
          canonical,
          canonical.startsWith('62') ? '0' + canonical.slice(2) : '',
        ].filter(Boolean),
      ),
    );
    return this.prisma.hrisAssistantContact.findFirst({
      where: { tenantId, phone: { in: candidates } },
      select: { id: true, phone: true, name: true, nik: true, enabled: true },
    });
  }

  /** Cek cepat whitelist sebelum download media / enqueue WAHA. */
  async isSenderWhitelisted(
    tenantId: string | null,
    chatIdOrPhone: string,
  ): Promise<boolean> {
    if (!tenantId || /@lid$/i.test(String(chatIdOrPhone || '').trim())) {
      return false;
    }
    if (!this.prisma?.hrisAssistantContact) return true;
    const contact = await this.findWhitelistedContact(tenantId, chatIdOrPhone);
    return Boolean(contact?.enabled);
  }

  /** Simpan & pancarkan pesan masuk WhatsApp langsung saat diterima (sebelum debounce 15 detik). */
  async recordIncomingMessageIfWhitelisted(
    tenantId: string,
    chatIdOrPhone: string,
    rawText: string,
    media?: { messageType?: string; mediaUrl?: string | null },
  ): Promise<{ allowed: boolean; id?: string }> {
    if (/@lid$/i.test(String(chatIdOrPhone || '').trim())) {
      return { allowed: false };
    }
    const phone = this.normalizePhone(chatIdOrPhone);
    if (!tenantId || !phone) return { allowed: false };

    let text = (rawText || '').trim();
    if (!text && media?.mediaUrl) {
      text =
        media.messageType === 'image'
          ? '[Mengirim gambar]'
          : media.messageType === 'document'
            ? '[Mengirim dokumen]'
            : '[Mengirim media]';
    }
    if (!text) return { allowed: false };

    if (this.prisma?.hrisAssistantContact) {
      const contact = await this.findWhitelistedContact(tenantId, chatIdOrPhone);
      if (!contact || !contact.enabled) {
        return { allowed: false };
      }
    }

    const persisted = await this.persistAndEmit(
      tenantId,
      phone,
      'user',
      text,
      'whatsapp',
      undefined,
      media,
    );
    return { allowed: true, ...(persisted.id ? { id: persisted.id } : {}) };
  }

  /** Normalisasi chatId WhatsApp menjadi nomor telepon bersih. */
  normalizePhone(chatIdOrPhone: string): string {
    return (chatIdOrPhone || '')
      .replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, '')
      .split(':')[0]
      .trim();
  }

  /** Normalisasi nomor menjadi format kanonik 62xxx untuk pencocokan whitelist. */
  canonicalPhone(chatIdOrPhone: string): string {
    return normalizeAssistantPhone(chatIdOrPhone);
  }

  async handleMessage(
    tenantId: string | null,
    chatIdOrPhone: string,
    rawText: string,
    source: 'whatsapp' | 'dashboard' = 'whatsapp',
    media?: { messageType?: string; mediaUrl?: string | null },
    options?: { skipUserPersist?: boolean; skipBotPersist?: boolean },
  ): Promise<HrisAssistantReply> {
    let text = (rawText || '').trim();
    if (!text && media?.mediaUrl) {
      text =
        media.messageType === 'image'
          ? '[Mengirim gambar]'
          : media.messageType === 'document'
            ? '[Mengirim dokumen]'
            : '[Mengirim media]';
    }
    if (!tenantId || !text) {
      return { handled: false };
    }

    // ponytail: webhook WA tidak lewat JwtAuthGuard (yang biasanya menolak hasSubscription:false),
    // jadi tenant trial yang sudah habis tetap bisa pakai Asisten HRD gratis lewat WhatsApp selamanya
    // kalau tidak dicek di sini juga. Sama persis pengecekan trial di auth.service.ts login().
    let tenantMeta: Record<string, any> | null = null;
    if (this.prisma?.tenant) {
      const tenant = await this.prisma.tenant
        .findUnique({ where: { id: tenantId } })
        .catch(() => null);
      tenantMeta = (tenant?.metadata as Record<string, any> | null) || null;
      if (isTrialExpired(tenant?.metadata)) {
        return {
          handled: true,
          reply:
            'Masa trial 14 hari perusahaan Anda telah berakhir. Hubungi tim ZAF untuk memperpanjang atau upgrade ke paket berbayar.',
        };
      }
      if (tenantMeta?.assistantEnabled === false) {
        return {
          handled: true,
          reply: 'Layanan Asisten HRD untuk perusahaan Anda sedang dinonaktifkan.',
        };
      }
    }

    if (/@lid$/i.test(String(chatIdOrPhone || '').trim())) {
      return { handled: false };
    }
    const phone = this.normalizePhone(chatIdOrPhone);
    const canonical = this.canonicalPhone(chatIdOrPhone) || phone;
    if (!phone) {
      return { handled: false };
    }
    const startedAt = Date.now();
    this.logger.log(
      `[HrisAssistant] Masuk pesan tenant=${tenantId} phone=${canonical} source=${source} len=${text.length} hasMedia=${Boolean(media?.mediaUrl)}`,
    );

    // 0. Penegakan Whitelist Nomor WA (per-tenant)
    let whitelistedContact: { id: string; phone: string; name: string; nik: string | null; enabled: boolean } | null =
      null;
    if (this.prisma?.hrisAssistantContact) {
      whitelistedContact = await this.findWhitelistedContact(tenantId, chatIdOrPhone);

      if (!whitelistedContact) {
        this.logger.log(
          `[HrisAssistant] Nomor ${canonical} tidak terdaftar di whitelist tenant ${tenantId}, diabaikan.`,
        );
        return {
          handled: false,
          blockedByWhitelist: true,
          reason: `Nomor +${canonical} belum terdaftar di Whitelist Nomor WA.`,
        };
      }

      if (!whitelistedContact.enabled) {
        this.logger.log(
          `[HrisAssistant] Nomor ${canonical} dinonaktifkan di whitelist tenant ${tenantId}, diblokir.`,
        );
        return {
          handled: false,
          blockedByWhitelist: true,
          reason: `Akses Asisten untuk nomor +${canonical} (${whitelistedContact.name}) sedang dinonaktifkan di whitelist.`,
        };
      }

      this.prisma.hrisAssistantContact
        .update({ where: { id: whitelistedContact.id }, data: { lastActiveAt: new Date() } })
        .catch(() => {});
    }

    // 1. Verifikasi nomor pengirim ke HRIS milik tenant ini (resolusi SSO per-tenant)
    const lookupStart = Date.now();
    let lookup = await this.hrisService.lookupKaryawan(tenantId, canonical);
    if ((!lookup?.success || !lookup?.data) && whitelistedContact?.nik) {
      const msg = String(lookup?.message || '');
      if (!lookup?.unreachable && !msg.toLowerCase().includes('belum dikonfigurasi')) {
        this.logger.log(
          `[HrisAssistant] Lookup via phone gagal, fallback via NIK tenant=${tenantId} nik=${whitelistedContact.nik}`,
        );
        lookup = await this.hrisService.lookupKaryawan(tenantId, undefined, whitelistedContact.nik);
      }
    }
    const lookupMs = Date.now() - lookupStart;
    if (!lookup?.success || !lookup?.data) {
      const msg = String(lookup?.message || '');
      if (lookup?.conflict) {
        this.logger.warn(
          `[HrisAssistant] Konflik nomor HP ganda di HRIS tenant=${tenantId} phone=${phone} (${lookupMs}ms)`,
        );
        return {
          handled: true,
          reply: 'Nomor WhatsApp Anda tercatat ganda pada lebih dari satu karyawan di HRIS. Mohon hubungi HRD untuk merapikan data nomor HP karyawan.',
        };
      }
      if (lookup?.unreachable) {
        this.logger.warn(
          `[HrisAssistant] Lookup HRIS/Console unreachable tenant=${tenantId} phone=${phone} err="${msg}" (${lookupMs}ms)`,
        );
        return {
          handled: true,
          reply: 'Maaf, koneksi ke server ZAF Console atau HRIS sedang lambat/terganggu. Silakan coba kirim pesan lagi sebentar.',
        };
      }
      if (msg.toLowerCase().includes('belum dikonfigurasi')) {
        this.logger.warn(
          `[HrisAssistant] HRIS tenant=${tenantId} belum terhubung/aktif di Console (${lookupMs}ms)`,
        );
        return {
          handled: true,
          reply: 'Integrasi HRIS untuk perusahaan Anda belum aktif atau belum terhubung di ZAF Console.',
        };
      }
      this.logger.log(`[HrisAssistant] Nomor ${phone} tidak terdaftar di HRIS tenant ${tenantId} (${lookupMs}ms), diabaikan.`);
      return { handled: false };
    }

    const employee = this.extractIdentity(lookup.data);
    if (!employee.nik) {
      this.logger.warn(`[HrisAssistant] Data lookup HRIS tenant=${tenantId} phone=${phone} tidak punya NIK.`);
      return { handled: false };
    }
    this.logger.log(
      `[HrisAssistant] Identitas terverifikasi tenant=${tenantId} nik=${employee.nik} role=${employee.isHrOrManager ? 'HR/Mgr' : 'Staff'} dept="${employee.department || '-'}" (${lookupMs}ms)`,
    );

    const memKey = `${tenantId}:${canonical}`;
    if (/^\/(reset|mulai ulang)$/i.test(text)) {
      this.memory.delete(memKey);
      if (this.prisma?.hrisAssistantMessage) {
        await this.prisma.hrisAssistantMessage
          .deleteMany({ where: { tenantId, phone: canonical } })
          .catch(() => {});
      }
      await (this.prisma as any)?.auditLog
        ?.create?.({
          data: {
            action: 'ASSISTANT_CHAT_RESET',
            module: 'HRIS_ASSISTANT',
            endpoint: source,
            status: 'SUCCESS',
            details: { tenantId, phone: canonical, nik: employee.nik },
          },
        })
        ?.catch?.(() => {});
      this.events$.next({
        type: 'reset',
        data: { tenantId, phone: canonical },
      });
      return {
        handled: true,
        reply: `Percakapan direset. Ada yang bisa saya bantu, ${employee.name}?`,
        employee,
      };
    }

    const userPersist = options?.skipUserPersist
      ? undefined
      : await this.persistAndEmit(
          tenantId,
          phone,
          'user',
          text,
          source,
          undefined,
          media,
        );
    const userMessageId = userPersist?.id;
    const saveDeferredUserTurn = () => {
      const currentHistory = this.getHistory(memKey);
      this.saveHistory(memKey, [
        ...currentHistory,
        { role: 'user', content: text },
      ]);
    };

    if (!this.openai) {
      const reply = 'Maaf, layanan AI Asisten HRD sedang belum dikonfigurasi.';
      let botPersist: { id?: string } | undefined;
      if (options?.skipBotPersist) {
        saveDeferredUserTurn();
      } else {
        botPersist = await this.persistAndEmit(tenantId, phone, 'bot', reply, source);
      }
      return {
        handled: true,
        reply,
        employee,
        userMessageId,
        botMessageId: botPersist?.id,
        ...(options?.skipBotPersist
          ? { deferredBotPersist: true, deferredUserText: text }
          : {}),
      };
    }

    const configuredQuota = tenantMeta?.assistantDailyQuota;
    const dailyQuota =
      configuredQuota !== undefined && Number.isFinite(Number(configuredQuota))
        ? Math.max(0, Number(configuredQuota))
        : DEFAULT_DAILY_QUOTA;
    if (dailyQuota > 0 && typeof this.prisma?.hrisAssistantMessage?.count === 'function') {
      const wibOffsetMs = 7 * 60 * 60 * 1000;
      const wibNow = new Date(Date.now() + wibOffsetMs);
      const startOfDayWib = new Date(
        Date.UTC(wibNow.getUTCFullYear(), wibNow.getUTCMonth(), wibNow.getUTCDate()) - wibOffsetMs,
      );
      const usedToday = await this.prisma.hrisAssistantMessage
        .count({
          where: {
            tenantId,
            sender: 'bot',
            createdAt: { gte: startOfDayWib },
          },
        })
        .catch(() => 0);
      if (usedToday >= dailyQuota) {
        this.logger.warn(
          `[HrisAssistant] Kuota harian tercapai tenant=${tenantId} used=${usedToday}/${dailyQuota}`,
        );
        const quotaReply = `Kuota harian Asisten HRD (${dailyQuota} balasan/hari) sudah habis. Silakan lanjutkan besok.`;
        let botPersist: { id?: string } | undefined;
        if (options?.skipBotPersist) {
          saveDeferredUserTurn();
        } else {
          botPersist = await this.persistAndEmit(tenantId, phone, 'bot', quotaReply, source);
        }
        return {
          handled: true,
          reply: quotaReply,
          employee,
          userMessageId,
          botMessageId: botPersist?.id,
          ...(options?.skipBotPersist
            ? { deferredBotPersist: true, deferredUserText: text }
            : {}),
        };
      }
    }

    const history = this.getHistory(memKey);
    const tools = this.buildTools(employee.isHrOrManager);
    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: 'system', content: this.buildSystemPrompt(employee) },
      ...history,
      { role: 'user', content: text },
    ];

    const toolsUsed: string[] = [];
    const toolCalls: HrisAssistantToolCall[] = [];
    let finalReply = '';

    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const completion = await this.openai.chat.completions.create(
          {
            model: this.model || 'gpt-4o-mini',
            messages,
            tools,
            tool_choice: 'auto',
            temperature: 0.2,
          },
          { timeout: 25_000 },
        );

        const choice = completion.choices?.[0]?.message;
        if (!choice) break;

        if (!choice.tool_calls || choice.tool_calls.length === 0) {
          finalReply = (choice.content || '').trim();
          break;
        }

        messages.push(choice);

        for (const call of choice.tool_calls) {
          if (call.type !== 'function') continue;
          const fnName = call.function.name;
          toolsUsed.push(fnName);
          let args: Record<string, any> = {};
          try {
            args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
          } catch {
            args = {};
          }
          const toolStart = Date.now();
          const result = await this.executeTool(tenantId, employee, fnName, args);
          const toolStatus = result?.success === false ? 'ERROR' : 'SUCCESS';
          this.logger.log(
            `[HrisAssistant] Tool ${fnName} tenant=${tenantId} nik=${employee.nik} args=${JSON.stringify(args)} status=${toolStatus} (${Date.now() - toolStart}ms)`,
          );
          toolCalls.push({
            name: fnName,
            params: args,
            result,
            status: toolStatus,
          });
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify(result),
          });
        }
      }
    } catch (err: any) {
      this.logger.error(`[HrisAssistant] Error AI/tool loop tenant=${tenantId}: ${err?.message || err}`);
      const errReply = 'Maaf, terjadi gangguan saat memproses permintaan Anda. Silakan coba lagi sebentar.';
      let botPersist: { id?: string } | undefined;
      if (options?.skipBotPersist) {
        saveDeferredUserTurn();
      } else {
        botPersist = await this.persistAndEmit(
          tenantId,
          phone,
          'bot',
          errReply,
          source,
          toolCalls,
        );
      }
      return {
        handled: true,
        reply: errReply,
        toolsUsed,
        toolCalls,
        employee,
        userMessageId,
        botMessageId: botPersist?.id,
        ...(options?.skipBotPersist
          ? { deferredBotPersist: true, deferredUserText: text }
          : {}),
      };
    }

    if (!finalReply) {
      finalReply = 'Maaf, saya belum bisa menemukan jawaban dari data HRIS saat ini.';
    }

    if (options?.skipBotPersist) {
      // Simpan giliran user segera agar konteks tetap terjaga walau kirim balasan WAHA gagal;
      // giliran assistant baru dikomit di recordBotReply setelah kirim WAHA sukses.
      saveDeferredUserTurn();
    } else {
      this.saveHistory(memKey, [
        ...history,
        { role: 'user', content: text },
        { role: 'assistant', content: finalReply },
      ]);
    }

    const botPersist = options?.skipBotPersist
      ? undefined
      : await this.persistAndEmit(
          tenantId,
          phone,
          'bot',
          finalReply,
          source,
          toolCalls,
        );

    this.logger.log(
      `[HrisAssistant] Selesai tenant=${tenantId} nik=${employee.nik} tools=[${toolsUsed.join(',') || '-'}] replyLen=${finalReply.length} totalMs=${Date.now() - startedAt}`,
    );

    return {
      handled: true,
      reply: finalReply,
      toolsUsed,
      toolCalls,
      employee,
      userMessageId,
      botMessageId: botPersist?.id,
      ...(options?.skipBotPersist
        ? { deferredBotPersist: true, deferredUserText: text }
        : {}),
    };
  }

  private extractIdentity(data: any): EmployeeIdentity {
    const nik = String(data.nik || data.employee_id || data.id || '').trim();
    const name = String(data.name || data.nama_karyawan || data.nama || 'Rekan Kerja').trim();
    const department = String(data.department || data.departemen || '').trim();
    const position = String(data.position || data.jabatan || data.role || '').trim();
    const isHrOrManager = isHrOrManagerRole({
      is_hr: data.is_hr,
      is_admin: data.is_admin,
      position,
    });
    return { nik, name, department, position, isHrOrManager };
  }

  private buildSystemPrompt(employee: EmployeeIdentity): string {
    return [
      `Anda adalah Asisten HRD internal perusahaan via WhatsApp.`,
      `Identitas penanya saat ini (sudah terverifikasi dari nomor WhatsApp):`,
      `- Nama: ${employee.name}`,
      `- NIK: ${employee.nik}`,
      `- Jabatan: ${employee.position || '-'}`,
      `- Departemen: ${employee.department || '-'}`,
      `- Akses HR/Manajemen: ${employee.isHrOrManager ? 'YA' : 'TIDAK (hanya data pribadi)'}`,
      ``,
      `Aturan wajib:`,
      `1. Gunakan tool yang tersedia untuk mengambil data nyata dari HRIS. Jangan pernah mengarang angka atau status.`,
      `2. Jika user tidak punya akses HR/Manajemen dan menanyakan data karyawan lain/rekap perusahaan, tolak dengan sopan.`,
      `3. Balas dalam bahasa Indonesia yang ramah, ringkas, dan rapi untuk WhatsApp (hindari markdown ** atau #, gunakan strip '-' untuk poin).`,
    ].join('\n');
  }

  private buildTools(isHrOrManager: boolean): OpenAI.Chat.Completions.ChatCompletionTool[] {
    const personalTools: OpenAI.Chat.Completions.ChatCompletionTool[] = [
      {
        type: 'function',
        function: {
          name: 'cek_sisa_cuti',
          description: 'Mengecek sisa kuota dan riwayat cuti karyawan penanya.',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      },
      {
        type: 'function',
        function: {
          name: 'cek_presensi_saya',
          description: 'Mengecek ringkasan presensi/kehadiran pribadi karyawan penanya.',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      },
      {
        type: 'function',
        function: {
          name: 'cek_slip_gaji_saya',
          description: 'Mengecek rincian slip gaji terbaru karyawan penanya.',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      },
    ];

    if (!isHrOrManager) {
      return personalTools;
    }

    const hrTools: OpenAI.Chat.Completions.ChatCompletionTool[] = [
      {
        type: 'function',
        function: {
          name: 'presensi_harian',
          description: 'Rekap presensi seluruh karyawan pada tanggal tertentu (YYYY-MM-DD). Kosongkan untuk hari ini.',
          parameters: {
            type: 'object',
            properties: {
              tanggal: { type: 'string', description: 'Tanggal YYYY-MM-DD' },
            },
            additionalProperties: false,
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'pengajuan_menunggu',
          description: 'Daftar pengajuan izin, sakit, cuti, dinas, atau lembur yang menunggu persetujuan.',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      },
      {
        type: 'function',
        function: {
          name: 'ringkasan_karyawan',
          description: 'Ringkasan jumlah karyawan aktif per departemen/cabang/status.',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      },
    ];

    return [...personalTools, ...hrTools];
  }

  private async executeTool(
    tenantId: string,
    employee: EmployeeIdentity,
    name: string,
    args: Record<string, any>,
  ): Promise<any> {
    switch (name) {
      case 'cek_sisa_cuti':
        return this.hrisService.getCutiBalance(tenantId, employee.nik);
      case 'cek_presensi_saya':
        return this.hrisService.getPresensiSummary(tenantId, employee.nik);
      case 'cek_slip_gaji_saya':
        return this.hrisService.getSlipGaji(tenantId, employee.nik);
      case 'presensi_harian': {
        if (!employee.isHrOrManager) {
          return { success: false, message: 'Akses ditolak: hanya untuk HR/Manager.' };
        }
        const rawTanggal =
          typeof args.tanggal === 'string' ? args.tanggal.trim() : undefined;
        if (rawTanggal && !/^\d{4}-\d{2}-\d{2}$/.test(rawTanggal)) {
          return {
            success: false,
            message: 'Format tanggal tidak valid. Gunakan format YYYY-MM-DD.',
          };
        }
        return this.hrisService.getDailyAttendance(tenantId, rawTanggal);
      }
      case 'pengajuan_menunggu':
        if (!employee.isHrOrManager) {
          return { success: false, message: 'Akses ditolak: hanya untuk HR/Manager.' };
        }
        return this.hrisService.getPendingRequests(tenantId);
      case 'ringkasan_karyawan':
        if (!employee.isHrOrManager) {
          return { success: false, message: 'Akses ditolak: hanya untuk HR/Manager.' };
        }
        return this.hrisService.getEmployeesSummary(tenantId);
      default:
        return { success: false, message: `Tool ${name} tidak dikenal.` };
    }
  }

  private getHistory(key: string): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
    const entry = this.memory.get(key);
    if (!entry || entry.expiresAt < Date.now()) {
      this.memory.delete(key);
      return [];
    }
    return entry.messages;
  }

  private saveHistory(
    key: string,
    messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[],
  ): void {
    if (this.memory.size >= MEMORY_MAX_ENTRIES && !this.memory.has(key)) {
      const now = Date.now();
      for (const [k, entry] of this.memory) {
        if (entry.expiresAt < now) this.memory.delete(k);
      }
      if (this.memory.size >= MEMORY_MAX_ENTRIES) {
        const oldestKey = this.memory.keys().next().value;
        if (oldestKey !== undefined) this.memory.delete(oldestKey);
      }
    }
    this.memory.set(key, {
      messages: messages.slice(-MEMORY_MAX_MESSAGES),
      expiresAt: Date.now() + MEMORY_TTL_MS,
    });
  }
}
