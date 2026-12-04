import React, { useEffect, useRef } from 'react';
import { useVisualViewport } from '../../hooks/useVisualViewport';

let openModalCount = 0;
let prevHtmlOverflow = '';
let prevBodyOverflow = '';

function lockBackgroundScroll() {
  if (typeof document === 'undefined') return;
  if (openModalCount === 0) {
    prevHtmlOverflow = document.documentElement.style.overflow;
    prevBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
  }
  openModalCount += 1;
}

function unlockBackgroundScroll() {
  if (typeof document === 'undefined') return;
  openModalCount = Math.max(0, openModalCount - 1);
  if (openModalCount === 0) {
    document.documentElement.style.overflow = prevHtmlOverflow;
    document.body.style.overflow = prevBodyOverflow;
  }
}

interface KeyboardAwareModalProps {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  variant?: 'sheet' | 'dialog';
  maxWidthClass?: string;
  zIndexClass?: string;
  header?: React.ReactNode;
  footer?: React.ReactNode;
  formWrap?: {
    onSubmit: (e: React.FormEvent) => void;
  };
  children: React.ReactNode;
}

/**
 * Reusable modal container anchored to window.visualViewport so forms, inputs,
 * and action buttons remain visible and scrollable when the iOS keyboard opens.
 */
export function KeyboardAwareModal({
  open,
  onClose,
  labelledBy,
  variant = 'sheet',
  maxWidthClass = 'max-w-lg',
  zIndexClass = 'z-50',
  header,
  footer,
  formWrap,
  children,
}: KeyboardAwareModalProps) {
  const viewport = useVisualViewport(open);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const focusTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) return;
    lockBackgroundScroll();
    return () => {
      unlockBackgroundScroll();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
      }
    };
  }, []);

  if (!open) return null;

  const handleFocusCapture = (e: React.FocusEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const tag = target.tagName;
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return;

    if (focusTimerRef.current !== null) {
      window.clearTimeout(focusTimerRef.current);
    }
    focusTimerRef.current = window.setTimeout(() => {
      focusTimerRef.current = null;
      if (typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }, 90);
  };

  const containerStyle: React.CSSProperties = viewport.supported
    ? {
        top: `${viewport.offsetTop}px`,
        left: `${viewport.offsetLeft}px`,
        width: `${viewport.width}px`,
        height: `${viewport.height}px`,
        paddingTop: 'max(env(safe-area-inset-top), 0.5rem)',
        paddingBottom: viewport.keyboardOpen
          ? '0.25rem'
          : 'max(env(safe-area-inset-bottom), 0px)',
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
      }
    : {
        paddingTop: 'max(env(safe-area-inset-top), 0.5rem)',
        paddingBottom: 'max(env(safe-area-inset-bottom), 0px)',
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
      };

  const alignmentClasses =
    variant === 'dialog'
      ? 'items-center justify-center p-3 sm:p-4'
      : viewport.keyboardOpen
        ? 'items-end justify-center sm:items-center sm:p-4'
        : 'items-end justify-center sm:items-center sm:p-4';

  const cardRadius =
    variant === 'dialog'
      ? 'rounded-3xl'
      : viewport.keyboardOpen
        ? 'rounded-t-3xl sm:rounded-3xl'
        : 'rounded-t-3xl sm:rounded-3xl';

  const content = (
    <>
      {header && <div className="shrink-0 px-5 pt-4 pb-3">{header}</div>}
      <div
        ref={bodyRef}
        onFocusCapture={handleFocusCapture}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4"
      >
        {children}
      </div>
      {footer && (
        <div className="shrink-0 border-t border-slate-200/80 bg-inherit px-5 pt-3 pb-4 dark:border-slate-800/80">
          {footer}
        </div>
      )}
    </>
  );

  return (
    <div
      style={containerStyle}
      className={`fixed inset-0 ${zIndexClass} flex ${alignmentClasses} bg-black/65`}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      data-keyboard-open={viewport.keyboardOpen ? 'true' : 'false'}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className={`animate-fade-in flex max-h-full w-full ${maxWidthClass} flex-col overflow-hidden ${cardRadius} border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-[#111827]`}
      >
        {formWrap ? (
          <form
            onSubmit={formWrap.onSubmit}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {content}
          </form>
        ) : (
          content
        )}
      </div>
    </div>
  );
}
