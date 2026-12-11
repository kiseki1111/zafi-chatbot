"use client";

import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { X, HelpCircle, ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";

interface MenuGuideBannerProps {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  onClose: () => void;
  className?: string;
  descriptionClassName?: string;
  mobileTouchTargets?: boolean;
}

export function MenuGuideBanner({
  title,
  description,
  actionLabel,
  onAction,
  onClose,
  className,
  descriptionClassName,
  mobileTouchTargets = false,
}: MenuGuideBannerProps) {
  return (
    <Card
      className={cn(
        "relative overflow-hidden border border-emerald-500/20 bg-gradient-to-r from-emerald-500/10 via-teal-500/5 to-transparent p-3.5 sm:p-4 mb-4 rounded-xl shadow-2xs animate-in fade-in-50 duration-200",
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <div className="h-8 w-8 rounded-lg bg-emerald-600/15 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shrink-0 mt-0.5">
          <HelpCircle className="h-4 w-4" />
        </div>

        <div className={cn("flex-1 min-w-0", mobileTouchTargets ? "pr-11" : "pr-6")}>
          <h4 className="text-xs sm:text-sm font-semibold text-foreground flex items-center gap-1.5">
            {title}
          </h4>
          <p className={cn("text-xs text-muted-foreground mt-0.5 leading-relaxed", descriptionClassName)}>
            {description}
          </p>

          {actionLabel && onAction && (
            <div className="mt-2.5">
              <Button
                size="sm"
                variant="outline"
                onClick={onAction}
                className={cn(
                  "h-7 px-2.5 text-xs text-emerald-700 dark:text-emerald-300 border-emerald-600/30 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 gap-1 font-medium",
                  mobileTouchTargets && "h-11 min-h-11 sm:h-7 sm:min-h-7",
                )}
              >
                {actionLabel} <ArrowRight className="h-3 w-3" />
              </Button>
            </div>
          )}
        </div>

        <button
          onClick={onClose}
          type="button"
          aria-label="Tutup panduan"
          className={cn(
            "absolute rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors",
            mobileTouchTargets
              ? "top-0.5 right-0.5 inline-flex h-11 w-11 items-center justify-center"
              : "top-2.5 right-2.5 p-1",
          )}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </Card>
  );
}
