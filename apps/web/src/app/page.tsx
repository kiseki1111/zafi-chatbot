"use client";

import { useEffect, useState } from "react";
import { useAppStore } from "@/lib/app-store";
import { useAuthStore } from "@/lib/auth-store";
import { LoginForm } from "@/components/auth/login-form";
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { NoSubscriptionModal } from "@/components/auth/no-subscription-modal";

export default function Home() {
  const { user, isAuthenticated, authView } = useAuthStore();
  const { theme } = useAppStore();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Recover expired access tokens transparently, then clear stale persisted login state.
  useEffect(() => {
    const originalFetch = window.fetch.bind(window);
    let refreshPromise: Promise<Response> | null = null;

    window.fetch = async (input, init) => {
      const session = useAuthStore.getState();
      if (!session.isAuthenticated || session.isDemoSession) return originalFetch(input, init);

      const request = new Request(input, init);
      const url = new URL(request.url);
      const isAuthRequest = ["/api/v1/auth/login", "/api/v1/auth/logout", "/api/v1/auth/refresh"].includes(url.pathname);
      const response = await originalFetch(request.clone());

      if (response.status !== 401 || url.origin !== window.location.origin || !url.pathname.startsWith("/api/v1/") || isAuthRequest) {
        return response;
      }
      if (useAuthStore.getState().user !== session.user) return response;

      refreshPromise ??= originalFetch("/api/v1/auth/refresh", { method: "POST" }).finally(() => {
        refreshPromise = null;
      });
      try {
        const refreshed = await refreshPromise;
        if (useAuthStore.getState().user !== session.user) return response;
        if (refreshed.ok) {
          const retry = await originalFetch(request.clone());
          if (retry.status !== 401) return retry;
        } else if (refreshed.status !== 401) {
          return response;
        }
      } catch {
        // A temporary network failure should not erase the persisted account.
        return response;
      }

      if (useAuthStore.getState().user === session.user) session.logout();
      return response;
    };
    return () => { window.fetch = originalFetch; };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("theme-transition");
    if (theme === "dark") root.classList.add("dark");
    else root.classList.remove("dark");
    // ponytail: lepas class setelah animasi selesai agar transisi lain tidak ikut terkunci
    const timer = window.setTimeout(() => root.classList.remove("theme-transition"), 350);
    return () => window.clearTimeout(timer);
  }, [theme]);

  if (!mounted) {
    return (
      <div className="min-h-screen grid place-items-center bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-emerald-600 border-t-transparent" />
      </div>
    );
  }

  if (!isAuthenticated) {
    if (authView === "forgot") return <ForgotPasswordForm />;
    return <LoginForm />;
  }

  const isUnsubscribed = user?.hasSubscription === false;

  return (
    <>
      <div className={isUnsubscribed ? "h-full w-full filter blur-sm pointer-events-none select-none transition-all duration-300" : "h-full w-full"}>
        <DashboardShell />
      </div>
      {isUnsubscribed && <NoSubscriptionModal />}
    </>
  );
}
