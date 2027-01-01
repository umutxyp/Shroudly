'use client';

import { useEffect, useState } from 'react';
import { CheckIcon, CopyIcon } from './icons';

/* Copies a short text (a folder, an address) when pressed, and says so for
 * a moment. */
export function CopyButton({ text, label, doneLabel, tone = 'btn-ghost', className = 'rounded-[8px] px-3 py-1.5 text-[12.5px]' }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const id = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(id);
  }, [copied]);
  const copy = async () => {
    let ok = false;
    try { ok = !!(await window.electron?.copyText?.(text)); } catch {}
    if (!ok) { try { await navigator.clipboard.writeText(text); ok = true; } catch {} }
    if (ok) setCopied(true);
  };
  return (
    <button type="button" onClick={copy}
            className={`btn ${tone} inline-flex items-center gap-1.5 font-semibold ${className}`}>
      {copied ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
      <span>{copied ? doneLabel : label}</span>
    </button>
  );
}

/* Proxy only (Settings → Connection): where Shroudly is reached now, with a
 * button that copies it, and what to change when another program had the
 * port it was on. proxy: the background process's status ({ port, taken }). */
export default function ProxyAddress({ proxy, t }) {
  const port = proxy && proxy.port;
  if (!port) return null;
  return (
    <div data-proxy-only className="flex flex-col items-start gap-2">
      <p className="m-0 text-[13px] leading-snug wrap-anywhere" style={{ color: 'var(--text-dim)' }}>
        {proxy.taken ? t('proxyOnlyMoved', { taken: proxy.taken, port }) : t('proxyOnlyOn', { port })}
      </p>
      <CopyButton text={`127.0.0.1:${port}`} label={t('copyAddress')} doneLabel={t('supportCopied')} />
    </div>
  );
}
