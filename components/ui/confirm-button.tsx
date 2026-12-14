"use client";

import { useEffect, useState, type ComponentProps, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

type Props = Omit<ComponentProps<typeof Button>, "onClick"> & {
  /** Shown after the first tap; the second tap runs onConfirm. */
  confirmLabel: ReactNode;
  onConfirm: () => void | Promise<void>;
};

/**
 * A button that needs two taps. Used instead of window.confirm, which phone
 * in-app browsers (Telegram, WhatsApp, Instagram) often block without a word,
 * so the action silently never happens.
 */
export function ConfirmButton({ confirmLabel, onConfirm, children, disabled, variant, ...rest }: Props) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);

  async function handle() {
    if (!armed) return setArmed(true);
    setArmed(false);
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      type="button"
      {...rest}
      variant={armed ? "destructive" : variant}
      disabled={disabled || busy}
      onClick={() => void handle()}
    >
      {busy ? "Working…" : armed ? confirmLabel : children}
    </Button>
  );
}
