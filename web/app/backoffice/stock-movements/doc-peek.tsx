"use client";

import Link from "next/link";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Align, Styled } from "@/lib/papers";
import { PaperPreview } from "../receipt-design/preview";

// A document link that peeks, after Carfection's ReceiptPeek (2026-12-06): hover it (long-press on a touch screen) and the
// paper springs out beside it without leaving the page, with the number and "Click to open" under it. A click still
// opens the document. Only one peek is on screen; once one is showing, the next opens with no delay, so the pointer
// can run down a column of documents. A paper is held once it has been loaded, and loaded as the pointer enters the row.

const OPEN_MS = 110;
const CLOSE_MS = 140;
const PRESS_MS = 380;

type Paper = { title: string; paper: { lines: Styled[]; logo: string | null; logoAt: number | null; logoAlign: Align } };

const held = new Map<string, Paper | null>();
const loading = new Map<string, Promise<Paper | null>>();

function load(kind: string, id: string, src: string): Promise<Paper | null> {
  const key = kind + ":" + id;
  const was = loading.get(key);
  if (was) return was;
  const p = fetch(`${src}?kind=${kind}&id=${id}`, { credentials: "same-origin" })
    .then(async (r) => (r.ok ? ((await r.json()) as Paper) : null))
    .catch(() => null)
    .then((v) => {
      held.set(key, v);
      loading.delete(key);
      return v;
    });
  loading.set(key, p);
  return p;
}

// Loads the papers of a list of documents quietly, a few at a time, top of the page first, so a peek opens at once.
export function PaperPrefetch({ docs, src }: { docs: { kind: string; id: string }[]; src: string }) {
  const key = docs.map((d) => d.kind + ":" + d.id).join(",");
  useEffect(() => {
    let stop = false;
    const list = key ? key.split(",").slice(0, 60) : [];
    (async () => {
      for (let i = 0; i < list.length && !stop; i += 3) {
        await Promise.all(list.slice(i, i + 3).map((k) => (held.has(k) ? null : load(k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1), src))));
      }
    })();
    return () => {
      stop = true;
    };
  }, [key, src]);
  return null;
}

// Only one peek on screen; handing over to the next is immediate.
let active: { owner: symbol; dismiss: () => void } | null = null;
let lastClosed = 0;
const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// `src` is the route that answers with the paper: the Movements page's own, or the sales journal's.
export function DocPeek({ kind, id, href, label, children, src = "/backoffice/stock-movements/peek", className, scroll }: { kind: string; id: string; href: string | null; label: string; children: ReactNode; src?: string; className?: string; scroll?: boolean }) {
  const [me] = useState(() => Symbol("peek"));
  const anchor = useRef<HTMLAnchorElement & HTMLSpanElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Paper | null | undefined>(undefined);
  const timers = useRef<{ open?: number; close?: number; press?: number }>({});
  const swallow = useRef(false);
  const key = kind + ":" + id;

  const dismiss = useCallback(() => {
    clearTimeout(timers.current.open);
    clearTimeout(timers.current.close);
    if (active?.owner === me) active = null;
    setOpen((was) => {
      if (was) lastClosed = Date.now();
      return false;
    });
  }, [me]);

  const show = useCallback(() => {
    clearTimeout(timers.current.open);
    clearTimeout(timers.current.close);
    if (active && active.owner !== me) active.dismiss();
    active = { owner: me, dismiss };
    setData(held.get(key));
    void load(kind, id, src).then((v) => setData(v));
    setOpen(true);
  }, [dismiss, id, key, kind, me, src]);

  // beside the link, on the side with room, and kept on the screen; again when the paper arrives and changes the height
  useLayoutEffect(() => {
    const el = box.current;
    const a = anchor.current?.getBoundingClientRect();
    if (!open || !el || !a) return;
    const pad = 12;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = a.right + 14;
    if (left + w > window.innerWidth - pad) left = a.left - w - 14;
    if (left < pad) left = Math.max(pad, (window.innerWidth - w) / 2);
    const top = Math.min(Math.max(pad, a.top + a.height / 2 - h / 2), Math.max(pad, window.innerHeight - h - pad));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    if (typeof el.animate === "function" && !reduced()) {
      el.animate([{ opacity: 0, transform: "scale(0.9)" }, { opacity: 1, transform: "scale(1)" }], { duration: 140, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
    }
  }, [open, data]);

  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && dismiss();
    // the page scrolling takes the peek away from its link; the paper scrolling inside it (a long one) does not
    const away = (e: Event) => {
      if (!(e.target instanceof Node && box.current?.contains(e.target))) dismiss();
    };
    window.addEventListener("keydown", esc);
    window.addEventListener("scroll", away, true);
    return () => {
      window.removeEventListener("keydown", esc);
      window.removeEventListener("scroll", away, true);
    };
  }, [open, dismiss]);

  useEffect(() => () => dismiss(), [dismiss]);

  const enter = () => {
    // fetched as the pointer arrives, so the paper is there by the time it opens
    if (!held.has(key)) void load(kind, id, src);
    clearTimeout(timers.current.close);
    clearTimeout(timers.current.open);
    // straight after another peek closed (running down a column), no wait
    const quick = Date.now() - lastClosed < 400;
    timers.current.open = window.setTimeout(show, quick ? 0 : OPEN_MS);
  };
  const leave = () => {
    clearTimeout(timers.current.open);
    clearTimeout(timers.current.close);
    timers.current.close = window.setTimeout(dismiss, CLOSE_MS);
  };

  const props = {
    ref: anchor,
    className: className ?? "peek-link",
    onMouseEnter: enter,
    onMouseLeave: leave,
    onFocus: enter,
    onBlur: leave,
    // a touch screen has no hover: a long press peeks, and the click that ends it does not open the document
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType !== "touch") return;
      swallow.current = false;
      timers.current.press = window.setTimeout(() => {
        swallow.current = true;
        show();
      }, PRESS_MS);
    },
    onPointerUp: () => clearTimeout(timers.current.press),
    onPointerCancel: () => clearTimeout(timers.current.press),
    onContextMenu: (e: React.MouseEvent) => {
      if (swallow.current) e.preventDefault();
    },
    onClick: (e: React.MouseEvent) => {
      if (swallow.current) {
        e.preventDefault();
        swallow.current = false;
        return;
      }
      dismiss();
    },
  };

  return (
    <>
      {href ? (
        <Link href={href} scroll={scroll} {...props}>
          {children}
        </Link>
      ) : (
        <span {...props} tabIndex={0}>
          {children}
        </span>
      )}
      {open &&
        createPortal(
          <div ref={box} className="peek" role="tooltip" onMouseEnter={() => clearTimeout(timers.current.close)} onMouseLeave={leave}>
            {data === undefined ? (
              <div className="peek-wait">Loading…</div>
            ) : data === null ? (
              <div className="peek-wait">This cannot be shown here.</div>
            ) : (
              <div className="peek-paper">
                <PaperPreview lines={data.paper.lines} columns={48} logo={data.paper.logo} logoAt={data.paper.logoAt} logoAlign={data.paper.logoAlign} />
              </div>
            )}
            <div className="peek-cap">
              <strong>{label}</strong>
              {href && <span> · Click to open</span>}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
