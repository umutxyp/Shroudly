'use client';

/*
 * The one card every notice is: an update, a site that stays shut, something
 * to restart, the support and the help card, the question about Tor. A pane
 * like the others in the window (.b-card: glass in the glass look), so a
 * notice belongs to the screen it comes up on. What it is about is told by
 * the icon's colour alone; the card itself never turns amber, green or blue.
 *
 * Where it stands: over the map on the Protection screen, under the state;
 * above the page elsewhere. The notices are kept in one element of their own
 * (Notices) that moves into the place of the screen shown (NoticeSlot), so
 * they go on listening, and keep what they know, from screen to screen.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from './icons';
import ClampedText from './ClampedText';

const TONE = {
  accent: ['var(--accent-soft)', 'var(--accent)'],
  warn: ['var(--warn-soft)', 'var(--warn)'],
};

/* title: what it says, in one line. body: a text (cut after three lines until
 * "More") or any element. percent: a hairline along the bottom edge. */
export function NoticeCard({ tone = 'accent', Icon, iconClass = '', title, body, children, onClose, closeLabel, percent = null, role = 'status', ...rest }) {
  const [soft, ink] = TONE[tone] || TONE.accent;
  return (
    <div role={role} className="notice b-card no-drag" {...rest}>
      <div className="notice-row">
        {Icon && <span className="notice-icon" style={{ background: soft, color: ink }}><Icon className={`h-[17px] w-[17px] ${iconClass}`} /></span>}
        <div className="notice-text">
          {title && <p className="notice-title wrap-anywhere">{title}</p>}
          {typeof body === 'string' && body
            ? <ClampedText text={body} className={title ? 'notice-body' : 'notice-body notice-lone'} />
            : body || null}
          {children}
        </div>
        {onClose && (
          <button type="button" onClick={onClose} aria-label={closeLabel} className="notice-close"><CloseIcon className="h-4 w-4" /></button>
        )}
      </div>
      {percent != null && <div className="notice-line"><div style={{ width: `${percent}%` }} /></div>}
    </div>
  );
}

/* The buttons, under the words; the one to press filled, the others plain. */
export const NoticeActions = ({ children }) => <div className="notice-actions">{children}</div>;
export const noticeBtn = (primary = true) => `btn ${primary ? 'btn-primary font-semibold' : 'btn-ghost font-medium'} notice-btn`;

let el = null;
function home() {
  if (!el && typeof document !== 'undefined') { el = document.createElement('div'); el.className = 'notices'; }
  return el;
}

/* urgent: shown even while the screen has a question of its own. */
export function Notices({ urgent = false, children }) {
  const [node, setNode] = useState(null);
  useEffect(() => { setNode(home()); }, []);
  useEffect(() => { if (node) node.toggleAttribute('data-urgent', urgent); }, [node, urgent]);
  return node ? createPortal(children, node) : null;
}

/* hold: the screen asks something itself (Tor); the notices wait behind it. */
export function NoticeSlot({ hold = false, className = '' }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const slot = ref.current; const node = home();
    if (slot && node) slot.appendChild(node);
    return () => { if (node && node.parentNode === slot) node.remove(); };
  }, []);
  return <div ref={ref} className={`notice-slot ${className}`} data-hold={hold ? '' : undefined} />;
}
