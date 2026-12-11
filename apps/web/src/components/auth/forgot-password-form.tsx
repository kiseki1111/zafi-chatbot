"use client";

import { Button } from "@/components/ui/button";
import { AuthShell } from "./auth-shell";
import { useAuthStore } from "@/lib/auth-store";
import { ArrowLeft, ShieldCheck } from "lucide-react";

export function ForgotPasswordForm() {
  const { setAuthView } = useAuthStore();

  const returnToLogin = () => setAuthView("login");

  return (
    <AuthShell
      title="Reset kata sandi"
      subtitle="Pengelolaan reset sandi mengikuti kebijakan akun perusahaan Anda."
    >
      <div className="rounded-lg border bg-muted/30 p-4 flex items-start gap-3" role="note">
        <ShieldCheck className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
        <p className="text-sm text-muted-foreground">
          Hubungi administrator sistem atau manajemen perusahaan untuk meminta reset kata sandi. Halaman ini tidak mengirim tautan reset otomatis.
        </p>
      </div>
      <Button type="button" onClick={returnToLogin} variant="outline" className="w-full h-10 mt-4">
        <ArrowLeft className="h-4 w-4" /> Kembali ke login
      </Button>
    </AuthShell>
  );
}
