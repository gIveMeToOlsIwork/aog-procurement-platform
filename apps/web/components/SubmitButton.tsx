"use client";

/**
 * A submit button that disables itself and swaps its label while the enclosing
 * server-action form is pending — via React 19's useFormStatus. It stops a
 * double-click on a slow connection (a phone over a tunnel) from firing the
 * mutation twice and raising a duplicate AOG / PO / dispatch. Must be rendered
 * INSIDE the <form> whose status it reflects.
 *
 * The login button stays a plain <button>: it posts to a route handler, not a
 * server action, so useFormStatus would never see it go pending.
 */
import { useFormStatus } from "react-dom";

export function SubmitButton({
  children,
  pendingLabel,
  className,
}: {
  children: React.ReactNode;
  pendingLabel?: string;
  className?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={pending} aria-busy={pending}>
      {pending ? (pendingLabel ?? children) : children}
    </button>
  );
}
