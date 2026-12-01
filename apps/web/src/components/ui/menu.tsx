import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils.ts';

const MenuContext = createContext<{ close: () => void }>({ close: () => {} });

const GAP = 4;
const MARGIN = 8;

function computeStyle(trigger: HTMLElement, panel: HTMLElement, align: 'start' | 'end') {
  const rect = trigger.getBoundingClientRect();
  const width = panel.offsetWidth;
  const height = panel.offsetHeight;
  const spaceBelow = window.innerHeight - rect.bottom - GAP;
  const spaceAbove = rect.top - GAP;
  const top =
    spaceBelow >= height || spaceBelow >= spaceAbove
      ? rect.bottom + GAP
      : Math.max(MARGIN, rect.top - GAP - height);
  const left = Math.min(
    Math.max(align === 'end' ? rect.right - width : rect.left, MARGIN),
    Math.max(MARGIN, window.innerWidth - width - MARGIN),
  );
  return { top, left };
}

/**
 * Controlled dropdown menu: a trigger button plus a fixed-position panel rendered in a portal
 * (safe inside drawers and scrollable containers). Closes on outside pointerdown and Escape
 * (the event is stopped so global Escape hotkeys, e.g. the issue drawer's, don't fire),
 * supports arrow-key navigation, and returns focus to the trigger on close.
 */
export function Menu({
  open,
  onOpenChange,
  label,
  display,
  disabled,
  triggerClassName,
  panelClassName,
  align = 'start',
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Accessible name of the trigger; include the current value for pickers. */
  label: string;
  display: ReactNode;
  /** Renders the value as static text with no interactive trigger. */
  disabled?: boolean;
  triggerClassName?: string;
  panelClassName?: string;
  align?: 'start' | 'end';
  children: ReactNode;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<{ top: number; left: number } | null>(null);

  const close = (refocus = true) => {
    setStyle(null);
    onOpenChange(false);
    if (refocus) triggerRef.current?.focus();
  };

  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!trigger || !panel) return;
    const update = () => setStyle(computeStyle(trigger, panel, align));
    update();
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.contains(target) && !trigger.contains(target)) {
        setStyle(null);
        onOpenChange(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [open, align, onOpenChange]);

  useLayoutEffect(() => {
    if (!open || !style) return;
    const panel = panelRef.current;
    if (!panel) return;
    const target =
      panel.querySelector<HTMLElement>('[data-autofocus]') ??
      panel.querySelector<HTMLElement>('[data-selected="true"]') ??
      panel.querySelector<HTMLElement>('[role="menuitem"]');
    target?.focus();
  }, [open, style]);

  const items = () =>
    [...(panelRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].filter(
      (item) => !item.hasAttribute('disabled'),
    );

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      if (!open) return;
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        onOpenChange(true);
      }
      return;
    }
    const list = items();
    if (list.length === 0) return;
    const index = list.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      (index < 0 ? list[0] : list[(index + 1) % list.length])!.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      (index < 0 ? list[list.length - 1] : list[(index - 1 + list.length) % list.length])!.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      list[0]!.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      list[list.length - 1]!.focus();
    }
  };

  if (disabled) {
    return (
      <div className={cn(triggerClassName, 'opacity-60')} aria-disabled>
        {display}
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        className={triggerClassName}
        onClick={(e) => {
          e.stopPropagation();
          onOpenChange(!open);
        }}
        onKeyDown={onKeyDown}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {display}
      </button>
      {open &&
        createPortal(
          <div
            ref={panelRef}
            role="menu"
            aria-label={label}
            className={cn('fixed z-50', panelClassName)}
            style={{
              top: style?.top ?? 0,
              left: style?.left ?? 0,
              visibility: style ? 'visible' : 'hidden',
            }}
            onKeyDown={onKeyDown}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <MenuContext.Provider value={{ close }}>{children}</MenuContext.Provider>
          </div>,
          document.body,
        )}
    </>
  );
}

export function MenuItem({
  onClick,
  selected,
  disabled,
  className,
  children,
}: {
  onClick?: () => void;
  selected?: boolean;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { close } = useContext(MenuContext);
  return (
    <button
      type="button"
      role="menuitem"
      data-selected={selected || undefined}
      disabled={disabled}
      className={className}
      onClick={() => {
        close();
        onClick?.();
      }}
    >
      {children}
    </button>
  );
}
