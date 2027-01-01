'use client';

/*
 * The one box Shroudly says things in that everybody should read: what a new
 * version changed, a note from its makers, an update. In the middle of the
 * window, over everything but the title bar (the window can always be moved
 * and closed), the same on every system: apple/App/Popup.swift and
 * android/.../Popup.kt draw the same box.
 *
 * It fits every language and every window: the text scrolls inside it when
 * it is long, and the buttons are always in sight below it, beside each
 * other where they fit and under each other where they do not, their words
 * on two lines rather than cut.
 */

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLinkIcon } from './icons';

/* actions: [{ label, onClick, href, primary, icon }], the first the one Enter
 * presses. onClose: Escape and a click beside the box; without it the box
 * stays until one of its buttons ends it. */
export default function Popup({ icon: Icon, title, actions = [], onClose = null, testid, children }) {
  const box = useRef(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement;
    box.current?.querySelector('[data-first]')?.focus({ preventScroll: true });
    const onKey = (e) => {
      if (e.key === 'Escape' && close.current) { e.preventDefault(); close.current(); return; }
      if (e.key !== 'Tab') return;
      // The keyboard stays in the box while it is open.
      const all = [...(box.current?.querySelectorAll('a[href], button:not(:disabled), [tabindex="0"]') || [])];
      if (!all.length) return;
      const at = all.indexOf(document.activeElement);
      const next = e.shiftKey ? (at <= 0 ? all.length - 1 : at - 1) : (at < 0 || at === all.length - 1 ? 0 : at + 1);
      e.preventDefault();
      all[next].focus();
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); try { before?.focus?.({ preventScroll: true }); } catch {} };
  }, []);

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="popup-over no-drag" role="dialog" aria-modal="true" aria-labelledby="popup-title" data-testid={testid}>
      <div className="tour-dim absolute inset-0" onClick={() => close.current?.()} />
      <div ref={box} className="popup pop-pane rise">
        <div className="popup-head">
          {Icon && <span className="popup-icon"><Icon className="h-5 w-5" /></span>}
          <h2 id="popup-title" className="popup-title wrap-anywhere">{title}</h2>
        </div>
        {/* Scrolled with the keyboard too (tabIndex), once it is longer than its room. */}
        <div className="popup-body scroll wrap-anywhere" tabIndex={-1}>{children}</div>
        {actions.length > 0 && (
          <div className="popup-actions">
            {actions.map((a, i) => {
              const cls = `btn ${a.primary ? 'btn-primary font-semibold' : 'btn-ghost font-medium'} popup-btn`;
              const inner = <>{a.icon ? <a.icon className="h-4 w-4" /> : a.href ? <ExternalLinkIcon className="h-4 w-4 rtl:-scale-x-100" /> : null}<span className="min-w-0 wrap-anywhere">{a.label}</span></>;
              const first = i === 0 ? { 'data-first': '' } : {};
              return a.href
                ? <a key={a.label} href={a.href} target="_blank" rel="noreferrer" onClick={a.onClick} className={cls} {...first}>{inner}</a>
                : <button key={a.label} type="button" onClick={a.onClick} className={cls} {...first}>{inner}</button>;
            })}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
