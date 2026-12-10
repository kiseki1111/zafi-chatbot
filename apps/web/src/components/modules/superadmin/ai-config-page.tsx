"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { Brain, Save, RefreshCw, Key, ShieldCheck, Cpu, ToggleRight, Sparkles, AlertTriangle } from "lucide-react";

interface AiConfig {
  defaultProvider: string;
  defaultModel: string;
  visionModel: string;
  embeddingModel: string;
  temperature: number;
  globalSystemPrompt: string;
  securityBypassMode: boolean;
}

const DEFAULT_CONFIG: AiConfig = {
  defaultProvider: "openrouter",
  defaultModel: "deepseek/deepseek-v4-flash-0731",
  visionModel: "meta-llama/llama-4-scout-17b-16e-instruct",
  embeddingModel: "qwen/qwen3-embedding-8b",
  temperature: 0.3,
  globalSystemPrompt: "Anda adalah asisten AI customer service profesional untuk bisnis properti dan UMKM di Indonesia.",
  securityBypassMode: false,
};

function extractWrappedData(json: unknown, context: string): unknown {
  if (!json || typeof json !== "object" || Array.isArray(json) || !("data" in json)) {
    throw new Error(`${context}: respons server tidak valid atau kosong`);
  }
  return (json as { data: unknown }).data;
}

function isValidOnboardingPayload(raw: unknown): boolean {
  if (typeof raw === "boolean" || raw === "true" || raw === "false") {
    return true;
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return "value" in raw || "disabled" in raw;
  }
  return false;
}

function parseOnboardingValue(raw: any): boolean {
  return Boolean(
    raw === true ||
      raw === "true" ||
      raw?.value === true ||
      raw?.value === "true" ||
      raw?.disabled === true
  );
}

export function AiConfigPage() {
  const [config, setConfig] = useState<AiConfig | null>(null);
  const [disableGlobalOnboarding, setDisableGlobalOnboarding] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isUnsetAiConfig, setIsUnsetAiConfig] = useState(false);
  const [isUnsetOnboarding, setIsUnsetOnboarding] = useState(false);

  const fetchConfig = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [aiResult, obResult] = await Promise.allSettled([
        fetch("/api/v1/platform/config/ai_config"),
        fetch("/api/v1/platform/config/disable_global_onboarding"),
      ]);

      const errors: string[] = [];

      if (aiResult.status === "rejected") {
        errors.push(`Konfigurasi AI: ${aiResult.reason?.message || "gagal menghubungi server"}`);
        setConfig(null);
        setIsUnsetAiConfig(false);
      } else {
        const aiRes = aiResult.value;
        if (!aiRes.ok) {
          const errJson = await aiRes.json().catch(() => null);
          errors.push(`Konfigurasi AI: ${errJson?.message || `HTTP ${aiRes.status}`}`);
          setConfig(null);
          setIsUnsetAiConfig(false);
        } else {
          try {
            const json = await aiRes.json();
            const val = extractWrappedData(json, "Konfigurasi AI");
            if (val === null) {
              setIsUnsetAiConfig(true);
              setConfig({ ...DEFAULT_CONFIG });
            } else if (val && typeof val === "object" && !Array.isArray(val)) {
              setIsUnsetAiConfig(false);
              setConfig({ ...DEFAULT_CONFIG, ...(val as Partial<AiConfig>) });
            } else {
              throw new Error("Konfigurasi AI: format respons server tidak valid");
            }
          } catch (parseErr: any) {
            errors.push(parseErr?.message || "Konfigurasi AI: respons JSON server tidak valid");
            setConfig(null);
            setIsUnsetAiConfig(false);
          }
        }
      }

      if (obResult.status === "rejected") {
        errors.push(`Onboarding Global: ${obResult.reason?.message || "gagal menghubungi server"}`);
        setDisableGlobalOnboarding(null);
        setIsUnsetOnboarding(false);
      } else {
        const obRes = obResult.value;
        if (!obRes.ok) {
          const errJson = await obRes.json().catch(() => null);
          errors.push(`Onboarding Global: ${errJson?.message || `HTTP ${obRes.status}`}`);
          setDisableGlobalOnboarding(null);
          setIsUnsetOnboarding(false);
        } else {
          try {
            const obJson = await obRes.json();
            const obRaw = extractWrappedData(obJson, "Onboarding Global");
            if (obRaw === null) {
              setIsUnsetOnboarding(true);
              setDisableGlobalOnboarding(false);
            } else if (isValidOnboardingPayload(obRaw)) {
              setIsUnsetOnboarding(false);
              setDisableGlobalOnboarding(parseOnboardingValue(obRaw));
            } else {
              throw new Error("Onboarding Global: format respons server tidak valid");
            }
          } catch (parseErr: any) {
            errors.push(parseErr?.message || "Onboarding Global: respons JSON server tidak valid");
            setDisableGlobalOnboarding(null);
            setIsUnsetOnboarding(false);
          }
        }
      }

      if (errors.length > 0) {
        const msg = errors.join(" | ");
        setLoadError(msg);
        toast.error(msg);
      }
    } catch (err: any) {
      const msg = err?.message || "Gagal memuat konfigurasi AI & sistem";
      setConfig(null);
      setDisableGlobalOnboarding(null);
      setLoadError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchConfig();
  }, []);

  const putPlatformConfig = async (key: string, value: unknown) => {
    const res = await fetch(`/api/v1/platform/config/${key}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ value }),
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => null);
      throw new Error(errJson?.message || `HTTP ${res.status}`);
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new Error(`Konfirmasi penyimpanan ${key} dari server bukan JSON yang valid`);
    }
    const saved = extractWrappedData(json, `Simpan ${key}`) as any;
    if (!saved || typeof saved !== "object" || !("value" in saved)) {
      throw new Error(`Server tidak mengembalikan konfirmasi nilai ${key} yang valid`);
    }
    return saved;
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config || disableGlobalOnboarding === null || loadError) return;
    setSaving(true);
    setSaveError(null);
    try {
      const [aiWrite, obWrite] = await Promise.allSettled([
        putPlatformConfig("ai_config", config),
        putPlatformConfig("disable_global_onboarding", disableGlobalOnboarding),
      ]);

      if (aiWrite.status === "fulfilled" && obWrite.status === "fulfilled") {
        const savedAi = aiWrite.value?.value;
        if (savedAi && typeof savedAi === "object" && !Array.isArray(savedAi)) {
          setConfig({ ...DEFAULT_CONFIG, ...savedAi });
        }
        const savedOb = obWrite.value?.value;
        if (savedOb !== undefined) {
          setDisableGlobalOnboarding(parseOnboardingValue(savedOb));
        }
        setIsUnsetAiConfig(false);
        setIsUnsetOnboarding(false);
        setSaveError(null);
        toast.success("Konfigurasi AI & Sistem platform berhasil disimpan!");
        return;
      }

      if (aiWrite.status === "rejected" && obWrite.status === "rejected") {
        const msg = `Gagal menyimpan Konfigurasi AI (${aiWrite.reason?.message || "error"}) dan Onboarding Global (${obWrite.reason?.message || "error"}). Memuat ulang nilai otoritatif dari server.`;
        setSaveError(msg);
        toast.error(msg);
        await fetchConfig();
        return;
      }

      const partialMsg =
        aiWrite.status === "fulfilled"
          ? `Penyimpanan parsial: Konfigurasi Model AI tersimpan, tetapi Onboarding Global gagal disimpan (${obWrite.status === "rejected" ? obWrite.reason?.message || "error" : "error"}). Memuat ulang nilai otoritatif dari server.`
          : `Penyimpanan parsial: Onboarding Global tersimpan, tetapi Konfigurasi Model AI gagal disimpan (${aiWrite.status === "rejected" ? aiWrite.reason?.message || "error" : "error"}). Memuat ulang nilai otoritatif dari server.`;
      setSaveError(partialMsg);
      toast.error(partialMsg);
      await fetchConfig();
    } catch (err: any) {
      const msg = err?.message || "Gagal menyimpan konfigurasi";
      setSaveError(msg);
      toast.error(msg);
      await fetchConfig();
    } finally {
      setSaving(false);
    }
  };

  const canRenderForm = Boolean(config && disableGlobalOnboarding !== null && !loadError);

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Konfigurasi Model AI & Sistem</h2>
          <p className="text-xs text-muted-foreground">
            Pengaturan engine AI global, model LLM default, vision, dan security bypass
          </p>
        </div>
        <Button onClick={fetchConfig} variant="outline" size="sm" className="h-8 text-xs gap-1.5" disabled={loading || saving}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
        </Button>
      </div>

      {loading && !canRenderForm ? (
        <div className="space-y-4">
          <Card className="p-5 space-y-3">
            <Skeleton className="h-5 w-52" />
            <div className="grid md:grid-cols-2 gap-4">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          </Card>
          <Card className="p-5 space-y-3">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-24 w-full" />
          </Card>
        </div>
      ) : !canRenderForm ? (
        <Card className="p-8 border-rose-300 bg-rose-50/50 dark:bg-rose-950/20 text-center space-y-3">
          <AlertTriangle className="h-8 w-8 text-rose-600 mx-auto" />
          <div className="space-y-1">
            <p className="text-sm font-bold text-rose-800 dark:text-rose-200">
              Gagal Memuat Konfigurasi AI &amp; Sistem
            </p>
            <p className="text-xs text-rose-700 dark:text-rose-300">{loadError}</p>
          </div>
          <Button onClick={fetchConfig} variant="outline" size="sm" className="h-8 text-xs gap-1.5 border-rose-300">
            <RefreshCw className="h-3.5 w-3.5" /> Coba Lagi
          </Button>
        </Card>
      ) : (
      <>
        {saveError && (
          <div className="p-3.5 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/40 text-rose-900 dark:text-rose-200 flex items-start gap-2.5 text-xs">
            <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Perhatian Penyimpanan Konfigurasi</p>
              <p className="opacity-90">{saveError}</p>
            </div>
          </div>
        )}

        {(isUnsetAiConfig || isUnsetOnboarding) && (
          <div className="p-3.5 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 flex items-start gap-2.5 text-xs">
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Sebagian Konfigurasi Belum Disimpan di Server</p>
              <p className="opacity-90">
                {[
                  isUnsetAiConfig && "Model AI & Prompt Global belum diset (menampilkan nilai awal siap simpan)",
                  isUnsetOnboarding && "Kontrol Onboarding Global belum diset (default: nonaktif / off)",
                ].filter(Boolean).join(" • ")}
              </p>
            </div>
          </div>
        )}

      <form onSubmit={handleSave} className="space-y-4">
        {/* Core Engine Config */}
        <Card className="p-5 space-y-4">
          <div className="flex items-center gap-2 border-b pb-3">
            <Cpu className="h-4 w-4 text-emerald-600" />
            <h3 className="font-bold text-sm">Model LLM & Provider Default</h3>
          </div>

          <div className="grid md:grid-cols-2 gap-4 text-xs">
            <div className="space-y-1.5">
              <Label>Provider AI Utama</Label>
              <Input
                value={config!.defaultProvider}
                onChange={(e) => setConfig({ ...config!, defaultProvider: e.target.value })}
                className="h-8 text-xs"
                placeholder="openrouter / openai"
              />
              <p className="text-[10px] text-muted-foreground">Penyedia routing API LLM global.</p>
            </div>

            <div className="space-y-1.5">
              <Label>Model Text / Chatbot Default</Label>
              <Input
                value={config!.defaultModel}
                onChange={(e) => setConfig({ ...config!, defaultModel: e.target.value })}
                className="h-8 text-xs font-mono"
                placeholder="deepseek/deepseek-v4-flash-0731"
              />
              <p className="text-[10px] text-muted-foreground">Model yang dipakai saat asisten bot merespons pelanggan.</p>
            </div>

            <div className="space-y-1.5">
              <Label>Model Vision (Analisis Foto)</Label>
              <Input
                value={config!.visionModel}
                onChange={(e) => setConfig({ ...config!, visionModel: e.target.value })}
                className="h-8 text-xs font-mono"
                placeholder="meta-llama/llama-4-scout-17b-16e-instruct"
              />
              <p className="text-[10px] text-muted-foreground">Dipakai saat pelanggan mengirim foto di WhatsApp.</p>
            </div>

            <div className="space-y-1.5">
              <Label>Model Embedding RAG</Label>
              <Input
                value={config!.embeddingModel}
                onChange={(e) => setConfig({ ...config!, embeddingModel: e.target.value })}
                className="h-8 text-xs font-mono"
                placeholder="qwen/qwen3-embedding-8b"
              />
              <p className="text-[10px] text-muted-foreground">Pencarian semantik pada Knowledge Base.</p>
            </div>
          </div>
        </Card>

        {/* Global Prompt & Tuning */}
        <Card className="p-5 space-y-4">
          <div className="flex items-center gap-2 border-b pb-3">
            <Brain className="h-4 w-4 text-indigo-600" />
            <h3 className="font-bold text-sm">Behavior & Global System Prompt</h3>
          </div>

          <div className="space-y-3 text-xs">
            <div className="space-y-1.5">
              <Label>Global System Prompt Baseline</Label>
              <Textarea
                rows={4}
                value={config!.globalSystemPrompt}
                onChange={(e) => setConfig({ ...config!, globalSystemPrompt: e.target.value })}
                className="text-xs"
              />
              <p className="text-[10px] text-muted-foreground">
                Instruksi dasar yang disuntikkan ke setiap prompt bot di seluruh tenant klien.
              </p>
            </div>

            <div className="space-y-1.5 max-w-xs">
              <Label>Temperature (0.0 - 1.0)</Label>
              <Input
                type="number"
                step="0.05"
                min="0"
                max="1"
                value={config!.temperature}
                onChange={(e) => setConfig({ ...config!, temperature: parseFloat(e.target.value) || 0.3 })}
                className="h-8 text-xs font-mono"
              />
              <p className="text-[10px] text-muted-foreground">Nilai rendah (0.1-0.3) membuat jawaban lebih faktual & minim halusinasi.</p>
            </div>
          </div>
        </Card>

        {/* Global Onboarding & User Experience Control */}
        <Card className="p-5 space-y-4 border-amber-500/20 bg-gradient-to-r from-amber-500/5 to-transparent">
          <div className="flex items-center gap-2 border-b pb-3">
            <Sparkles className="h-4 w-4 text-amber-600" />
            <h3 className="font-bold text-sm">Kontrol Onboarding Pengguna Global</h3>
          </div>

          <div className="flex items-center justify-between gap-4 p-3 rounded-xl bg-card border">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-xs text-foreground">
                  Nonaktifkan Onboarding Otomatis untuk Semua Akun Klien
                </span>
                {disableGlobalOnboarding && (
                  <Badge variant="outline" className="text-[10px] bg-amber-50 text-amber-700 border-amber-300">
                    Nonaktif Global
                  </Badge>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                Jika diaktifkan, wizard onboarding 3-langkah <strong>TIDAK AKAN PERNAH</strong> muncul secara otomatis pada akun tenant baru mana pun saat pertama kali login.
              </p>
            </div>
            <Switch
              checked={disableGlobalOnboarding!}
              onCheckedChange={setDisableGlobalOnboarding}
            />
          </div>
        </Card>

        <div className="flex justify-end">
          <Button type="submit" disabled={saving || loading} className="bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5 text-xs">
            <Save className="h-4 w-4" /> {saving ? "Menyimpan..." : "Simpan Konfigurasi AI"}
          </Button>
        </div>
      </form>
      </>
      )}
    </div>
  );
}
