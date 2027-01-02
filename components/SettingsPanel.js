'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { exitWithPlace } from './exitPlace';
import { fmtInt } from './fmt';
import { agoText, dateText } from './intl';
import { ACCENTS, DEFAULT_LOOK, THEMES, LOGO_ACCENT, LOGO_GROUPS, LOGO_IDS, applyAppearance, chooseLogo, logoSrc, readAppearance, readLogoAccent, setLogoAccent, useLogo } from './Appearance';
import {
  AlertTriangleIcon, CheckCircleIcon, CheckIcon, InfoIcon, ShieldAlertIcon,
  FlagIcon, SpinnerIcon, XCircleIcon, ZapIcon, SlidersIcon, RouteIcon, ServerIcon, EyeIcon,
} from './icons';
import Select from './Select';
import ProxyAddress from './ProxyAddress';
import ReportDialog from './ReportDialog';
import useReportOffered from './useReportOffered';
import { NOT_FROM } from './helpNudge';
import { probeView } from './probeView';
import WhyLine from './WhyLine';
import { OWN_SERVER_ERRORS, OWN_SERVER_WHY, OWN_SERVER_UNSUPPORTED, maskLink, serverShown, abroadHint } from './ownServerText';

/* The technique, one choice (as on Android): Auto finds what works for each
 * site by itself (the engine's auto mode); any other is that one technique
 * for every site, nothing else tried. Two controls, a list and an "Auto
 * mode" switch, could say opposite things. The engine's specs are not shown:
 * they meant nothing to the person choosing. */
const STRATEGIES = [
  { id: 'auto', labelKey: 'stratAuto', spec: 'split(sni)', auto: true },
  { id: 'split-sni', labelKey: 'stratSplitSni', spec: 'split(sni)', auto: false },
  { id: 'disorder-sni', labelKey: 'stratDisorderSni', spec: 'disorder(sni)', auto: false },
  { id: 'split-sni-mid', labelKey: 'stratSplitMid', spec: 'split(sni_mid)', auto: false },
  { id: 'double-split', labelKey: 'stratDoubleSplit', spec: 'split(1),split(sni)', auto: false },
  { id: 'split2', labelKey: 'stratSplit2', spec: 'split(2)', auto: false },
  // One technique for every site from the first packet, as some other tools
  // do: the handshake in four TLS records; the request in random 100-200
  // byte segments; an urgent byte one in plus a record cut near the name's
  // end. Not in Auto's list (core/src/strategy.c says why).
  { id: 'multi-rec', labelKey: 'stratMultiRec', spec: 'tlsrec(sni+1),tlsrec(sni_mid),tlsrec(sni_end-1)', auto: false },
  { id: 'chop', labelKey: 'stratChop', spec: 'chop(100-200)', auto: false },
  { id: 'oob-rec', labelKey: 'stratOobRec', spec: 'oob(1),tlsrec(sni_end-5)', auto: false },
  // Off: connections untouched, encrypted DNS only (issue #37).
  { id: 'none', labelKey: 'stratNone', spec: 'none', auto: false },
];

/* advancedAvailable().reasonCode → translation key */
const ADV_REASON_KEYS = {
  mac_unsupported: 'advReasonMacUnsupported',
  arch_unsupported: 'advReasonArchUnsupported',
  // The 32-bit Shroudly on a 64-bit Windows: the 64-bit one has it.
  wrong_build: 'advReasonWrongBuild',
  not_built: 'advReasonNotBuilt',
  windivert_missing: 'advReasonWindivertMissing',
  platform_unsupported: 'advReasonPlatformUnsupported',
  // An installed Shroudly whose Advanced mode files an antivirus took.
  files_missing: 'advReasonFilesMissing',
};
/* startAdvanced().code → translation key */
const ADV_ERROR_KEYS = {
  declined: 'advErrorDeclined',
  elevation_unavailable: 'advErrorElevationUnavailable',
  // Linux: no polkit agent in the session to show the password window.
  no_agent: 'advErrorNoAgent',
  start_failed: 'advErrorStartFailed',
  timeout: 'advErrorTimeout',
  // An antivirus refused it, or took its files (main.js securityBlocked).
  security_blocked: 'advErrorSecurity',
  files_missing: 'advReasonFilesMissing',
  // Windows 7 without the SHA-2 update cannot check the driver's signature.
  needs_sha2: 'advErrorNeedsSha2',
};
const PROBE_TIMEOUT_MS = 25000;

function advReasonText(info, t) {
  const key = info && ADV_REASON_KEYS[info.reasonCode];
  if (key) return t(key);
  return info?.reason || t('advancedUnavailable');
}

/* What went wrong, in words. The system's own error ("WinDivertOpen failed:
 * error 577") is in the log, for a report, not here. */
export function advErrorMessage(r, t) {
  // The WinDivert driver refused: said with Windows' error code, for a report.
  if (r && r.code === 'security_blocked' && r.kind === 'driver') {
    return { text: t('securityDriverBody', { code: r.win32 ?? '?' }), tone: 'warn' };
  }
  // Ended from outside without a word: an antivirus only may have; what to
  // do, without saying it did.
  if (r && r.code === 'security_blocked' && r.certain === false) {
    return { text: t('securityAdvancedBody'), tone: 'warn' };
  }
  const key = r && ADV_ERROR_KEYS[r.code];
  if (key) return { text: t(key), tone: ['declined', 'security_blocked', 'files_missing'].includes(r.code) ? 'warn' : 'danger' };
  return { text: t('advErrorGeneric'), tone: 'danger' };
}

/* No Advanced mode on this system at all (macOS, an unsupported processor
 * or system): nothing to offer and nothing to say about it. Its files
 * missing or not built in is said, with what to do. */
const NO_ADVANCED_HERE = ['mac_unsupported', 'platform_unsupported', 'arch_unsupported'];

function normalizeHost(input) {
  let h = String(input || '').trim();
  h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');   // scheme
  h = h.split(/[/?#]/)[0];                          // path, query
  h = h.replace(/^[^@]*@/, '');                     // credentials
  return h.toLowerCase();
}

/* Mirrors SystemProxy.isHostname in the main process. The list is written into
 * the file the browser consults for EVERY request, so a malformed entry would
 * not simply be ignored — it would stop proxy resolution and take all browsing
 * with it. Rather than fail quietly, bad lines are dropped and named. */
function isHostname(d) {
  if (typeof d !== 'string' || d.length < 3 || d.length > 253) return false;
  if (!/^[a-z0-9.-]+$/.test(d)) return false;
  if (d.startsWith('.') || d.endsWith('.') || d.includes('..')) return false;
  const labels = d.split('.');
  if (labels.length < 2) return false;
  return labels.every((l) => l.length >= 1 && l.length <= 63 && !l.startsWith('-') && !l.endsWith('-'));
}

function Section({ title, titleId, children }) {
  // The B design: the group's name above, its rows in one card.
  return (
    <section className="flex flex-col gap-2">
      {title && (
        <h2 id={titleId} className="px-1 text-[12px] font-semibold leading-snug" style={{ color: 'var(--text-dim)' }}>{title}</h2>
      )}
      <div className="b-card b-group px-4 py-1.5">{children}</div>
    </section>
  );
}

/* Whole row is the switch: bigger click target, label read by screen readers. */
function Toggle({ label, desc, checked, onChange, disabled }) {
  const { isRTL } = useLanguage();
  const descId = useId();
  const shift = checked ? (isRTL ? -20 : 20) : 0;
  return (
    <div className="-mx-4">
    <button
      type="button"
      role="switch"
      aria-checked={!!checked}
      aria-describedby={desc ? descId : undefined}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="row-hover flex w-full items-center justify-between gap-4 px-4 py-3 text-start"
    >
      <span className="min-w-0 flex-1">
        {/* Unavailable: the label and the switch dimmed, the sentence that
            says why kept readable (globals.css). */}
        <span className="toggle-label block text-[14px] leading-snug" style={{ color: 'var(--text)' }}>{label}</span>
        {desc && (
          <span id={descId} className="mt-0.5 block text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{desc}</span>
        )}
      </span>
      <span aria-hidden className="switch-track relative h-6 w-11 shrink-0 rounded-full" data-on={!!checked}>
        <span
          className="switch-knob absolute top-[2px] h-[18px] w-[18px] rounded-full"
          style={{ insetInlineStart: 2, transform: `translateX(${shift}px)` }}
        />
      </span>
    </button>
    </div>
  );
}

function Notice({ tone = 'info', Icon, children }) {
  const c = {
    info:   { bg: 'var(--accent-soft)', line: 'var(--accent-line)', fg: 'var(--accent)' },
    ok:     { bg: 'var(--ok-soft)', line: 'var(--ok-line)', fg: 'var(--ok)' },
    warn:   { bg: 'var(--warn-soft)', line: 'var(--warn-line)', fg: 'var(--warn)' },
    danger: { bg: 'var(--danger-soft)', line: 'var(--danger-line)', fg: 'var(--danger)' },
  }[tone];
  return (
    <div className="flex items-start gap-2.5 rounded-[var(--radius-sm)] p-3 text-[13px] leading-snug"
         style={{ background: c.bg, border: `1px solid ${c.line}` }}>
      {Icon && <Icon className="mt-[1px] h-4 w-4" style={{ color: c.fg }} />}
      <div className="min-w-0 flex-1 wrap-anywhere">{children}</div>
    </div>
  );
}

/* "DNS server" (issue #34): automatic (the built-in encrypted DNS) or one of
 * the user's own. What is typed is asked once before it is used, and the
 * answer shown; one that does not answer is used only when the user says
 * so (and, if it stops answering, the built-in one answers meanwhile). */
const DNS_KINDS = [
  { value: 'doh', labelKey: 'dnsKindDoh', example: 'https://dns.google/dns-query' },
  { value: 'dot', labelKey: 'dnsKindDot', example: 'dns.quad9.net' },
  { value: 'tcp', labelKey: 'dnsKindTcp', example: '8.8.8.8' },
  { value: 'udp', labelKey: 'dnsKindUdp', example: '1.1.1.1' },
  // Oblivious DoH (issue #126): the target, and optionally a relay after it.
  { value: 'odoh', labelKey: 'dnsKindOdoh', example: 'odoh.cloudflare-dns.com', descKey: 'dnsOdohDesc' },
];
const DNS_ERRORS = { empty: 'dnsErrorEmpty', url: 'dnsErrorUrl', host: 'dnsErrorHost', port: 'dnsErrorPort', kind: 'dnsErrorHost', proxy: 'dnsErrorProxy' };
// A proxy of the user's own for the server's connections (#58): not for UDP.
// ODoH goes through its relay instead.
const proxyFor = (kind) => kind !== 'auto' && kind !== 'udp' && kind !== 'odoh';

function DnsServer({ value, onSave }) {
  const { t } = useLanguage();
  const labelId = useId();
  const saved = value && typeof value === 'object' ? value : null;
  const [kind, setKind] = useState(saved ? saved.kind : 'auto');
  const [text, setText] = useState(saved ? saved.server : '');
  const [strict, setStrict] = useState(!!(saved && saved.strict));
  const [proxy, setProxy] = useState((saved && saved.proxy) || '');
  const [state, setState] = useState(null);   // { testing } | { ok, ms, address } | { error | invalid, tried }
  useEffect(() => {
    setKind(saved ? saved.kind : 'auto');
    setText(saved ? saved.server : '');
    setStrict(!!(saved && saved.strict));
    setProxy((saved && saved.proxy) || '');
  }, [saved && saved.kind, saved && saved.server, saved && saved.strict, saved && saved.proxy]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (k) => {
    setKind(k); setState(null);
    if (k === 'auto') { if (saved) onSave(null); return; }
    if (saved && saved.kind === k) setText(saved.server);
    else if (!saved || saved.kind !== k) setText('');
  };
  const use = async () => {
    const v = { kind, server: text.trim(), strict, proxy: proxyFor(kind) ? proxy.trim() : '' };
    // Asked before and it did not answer: the user says use it anyway.
    if (state && state.tried === `${v.kind} ${v.server} ${v.proxy}` && !state.invalid) { onSave(v); setState(null); return; }
    setState({ testing: true });
    let r;
    try { r = await window.electron.testDns(v); } catch { r = { ok: false, error: 'no answer' }; }
    if (r && r.ok) { onSave(v); setState({ ok: true, ms: r.ms, address: r.address }); return; }
    setState({ ...(r || {}), tried: `${v.kind} ${v.server} ${v.proxy}` });
  };
  const current = DNS_KINDS.find((k) => k.value === kind);
  const proxyNow = proxyFor(kind) ? proxy.trim() : '';
  const dirty = !saved || saved.kind !== kind || saved.server !== text.trim() || (saved.proxy || '') !== proxyNow;
  const anyway = state && state.tried === `${kind} ${text.trim()} ${proxyNow}` && !state.invalid;

  return (
    <div className="py-2.5">
      <p id={labelId} className="mb-1.5 text-[14px] font-medium leading-snug" style={{ color: 'var(--text)' }}>{t('dnsServer')}</p>
      <Select
        value={kind}
        ariaLabelledBy={labelId}
        options={[{ value: 'auto', label: t('dnsServerAuto') }, ...DNS_KINDS.map((k) => ({ value: k.value, label: t(k.labelKey) }))]}
        onChange={pick}
      />
      {kind !== 'auto' && (
        <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim() && !(state && state.testing)) use(); }}>
          <input
            value={text}
            onChange={(e) => { setText(e.target.value); if (state && !state.testing) setState(null); }}
            placeholder={current ? current.example : ''}
            aria-label={t('dnsServer')}
            dir="ltr"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            inputMode="url"
            className="field mono min-w-[150px] flex-[1_1_180px] px-3 py-2 text-[13px]"
            style={{ textAlign: 'start' }}
          />
          <button
            type="submit"
            disabled={!text.trim() || !!(state && state.testing) || (!dirty && !anyway)}
            className="btn btn-primary flex-[0_0_auto] rounded-[var(--radius-sm)] px-4 py-2 text-[13px] font-semibold"
          >
            {state && state.testing && <SpinnerIcon className="spin h-4 w-4" />}
            <span>{state && state.testing ? t('testing') : anyway ? t('dnsServerUseAnyway') : t('dnsServerUse')}</span>
          </button>
          {proxyFor(kind) && (
            <label className="block basis-full">
              <span className="mb-1 block text-[12.5px] font-medium" style={{ color: 'var(--text)' }}>{t('dnsServerProxy')}</span>
              <input
                value={proxy}
                onChange={(e) => { setProxy(e.target.value); if (state && !state.testing) setState(null); }}
                placeholder="socks5://127.0.0.1:1080"
                dir="ltr"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                inputMode="url"
                className="field mono w-full px-3 py-2 text-[13px]"
                style={{ textAlign: 'start' }}
              />
              <span className="mt-1 block text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('dnsServerProxyDesc')}</span>
            </label>
          )}
        </form>
      )}
      <div aria-live="polite">
        {state && state.ok && (
          <p className="mt-2 flex items-start gap-1.5 text-[12px] leading-snug" style={{ color: 'var(--ok)' }}>
            <CheckCircleIcon className="mt-[1px] h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0">{t('dnsServerOk', { ms: state.ms, address: state.address })}</span>
          </p>
        )}
        {state && (state.invalid || state.error) && (
          <p className="mt-2 flex items-start gap-1.5 text-[12px] leading-snug" style={{ color: 'var(--warn)' }}>
            <AlertTriangleIcon className="mt-[1px] h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0">{state.invalid ? t(DNS_ERRORS[state.invalid] || 'dnsErrorHost', { example: current ? current.example : '' }) : t('dnsServerFails', { error: state.error })}</span>
          </p>
        )}
      </div>
      {current && current.descKey && (
        <p className="mt-2 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t(current.descKey)}</p>
      )}
      {kind !== 'auto' && (
        <p className="mt-2 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('dnsServerDesc')}</p>
      )}
      {/* The exception to the line above. */}
      {kind !== 'auto' && (
        <label className="mt-2 flex cursor-pointer items-start gap-2 text-[12.5px] leading-snug" style={{ color: 'var(--text-dim)' }}>
          <input
            type="checkbox"
            className="mt-[2px]"
            checked={strict}
            onChange={(e) => {
              const v = e.target.checked;
              setStrict(v);
              // The server in use already: the choice applies at once.
              if (saved && saved.kind === kind && saved.server === text.trim()) onSave({ ...saved, strict: v });
            }}
          />
          <span className="min-w-0">
            <span className="block font-medium" style={{ color: 'var(--text)' }}>{t('dnsServerStrict')}</span>
            <span className="block" style={{ color: 'var(--text-faint)' }}>{t('dnsServerStrictDesc')}</span>
          </span>
        </label>
      )}
    </div>
  );
}

/* "Your own server": every site through a server the user names, as one
 * link (SOCKS5, HTTP or Shadowsocks; electron/own-server.js). Tested
 * before it is used, as the DNS server is: a site's certificate has to
 * come through it. Saved: what it is (never the password), and the way to
 * stop using it. */
function OwnServer({ value, list, onSave, onRemove }) {
  const { t, language } = useLanguage();
  const descId = useId();
  const saved = typeof value === 'string' ? value : '';
  const [text, setText] = useState(saved);
  const [state, setState] = useState(null);   // { testing } | { ok, ms } | { why | invalid, method, tried }
  const [editing, setEditing] = useState(false);
  useEffect(() => { setText(saved); }, [saved]);
  // The saved link's password covered while the field is not being edited.
  const covered = !editing && !!saved && text === saved;

  const use = async (link) => {
    // A saved one is used as it is, its password never shown in the field;
    // tried and failed, a second tap uses it anyway.
    const v = (typeof link === 'string' ? link : text).trim();
    // Tested before and it did not work: the user says use it anyway.
    if (state && state.tried === v && !state.invalid) { if (await onSave(v)) setState(null); return; }
    setState({ testing: true });
    let r;
    try { r = await window.electron.testOwnServer(v); } catch { r = { ok: false, why: 'noAnswer' }; }
    if (r && r.ok) { setState((await onSave(v)) ? { ok: true, ms: r.ms, ip: r.ip || null, loc: r.loc || null } : { invalid: 'format', tried: v }); return; }
    setState({ ...(r || {}), tried: v });
  };
  const off = async () => { if (await onSave(null)) { setText(''); setState(null); } };
  const dirty = text.trim() !== saved;
  const anyway = state && state.tried === text.trim() && !state.invalid;
  const shown = serverShown(saved);
  // The others kept (issue #114): used again with a tap, or removed.
  const others = (Array.isArray(list) ? list : []).filter((l) => typeof l === 'string' && l && l !== saved);

  return (
    <div>
      <p id={descId} className="text-[12.5px] leading-snug" style={{ color: 'var(--text-dim)' }}>{t('ownServerDesc')}</p>
      <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim() && !(state && state.testing)) use(); }}>
        <input
          value={covered ? maskLink(saved) : text}
          onFocus={() => setEditing(true)}
          onBlur={() => setEditing(false)}
          onChange={(e) => { setText(e.target.value); if (state && !state.testing) setState(null); }}
          placeholder="socks5://1.2.3.4:1080 · ss://…"
          aria-label={t('ownServer')}
          aria-describedby={descId}
          dir="ltr"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          inputMode="url"
          className="field mono min-w-[150px] flex-[1_1_180px] px-3 py-2 text-[13px]"
          style={{ textAlign: 'start' }}
        />
        <button
          type="submit"
          disabled={!text.trim() || !!(state && state.testing) || (!dirty && !anyway)}
          className="btn btn-primary flex-[0_0_auto] rounded-[var(--radius-sm)] px-4 py-2 text-[13px] font-semibold"
        >
          {state && state.testing && <SpinnerIcon className="spin h-4 w-4" />}
          <span>{state && state.testing ? t('testing') : anyway ? t('dnsServerUseAnyway') : t('dnsServerUse')}</span>
        </button>
      </form>
      <div aria-live="polite">
        {state && state.ok && (
          <p className="mt-2 flex items-start gap-1.5 text-[12px] leading-snug" style={{ color: 'var(--ok)' }}>
            <CheckCircleIcon className="mt-[1px] h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0">{state.ip ? t('ownServerOkExit', { ms: state.ms, ip: exitWithPlace(state.ip, state.loc, language) }) : t('ownServerOk', { ms: state.ms })}</span>
          </p>
        )}
        {state && (state.invalid || state.why) && (
          <p className="mt-2 flex items-start gap-1.5 text-[12px] leading-snug" style={{ color: 'var(--warn)' }}>
            <AlertTriangleIcon className="mt-[1px] h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0">{state.invalid
              ? t(OWN_SERVER_ERRORS[state.invalid] || 'ownServerErrFormat', { method: state.method || '', what: OWN_SERVER_UNSUPPORTED[state.what] || state.what || '' })
              : t('ownServerFails', { why: t(OWN_SERVER_WHY[state.why] || 'ownServerWhyNoAnswer') })}</span>
          </p>
        )}
      </div>
      {saved && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 text-[12.5px] leading-snug wrap-anywhere" style={{ color: 'var(--text)' }}>
            {t('ownServerInUse', { server: shown || '…' })}
          </p>
          <button type="button" onClick={off} className="btn btn-ghost flex-[0_0_auto] rounded-[var(--radius-sm)] px-3 py-1.5 text-[12.5px] font-semibold">
            {t('ownServerOff')}
          </button>
        </div>
      )}
      {others.length > 0 && (
        <div className="mt-3">
          <p className="text-[12px] font-semibold leading-snug" style={{ color: 'var(--text-dim)' }}>{t('ownServerSaved')}</p>
          <ul className="mt-1.5 flex flex-col gap-1.5">
            {others.map((l) => (
              <li key={l} className="flex flex-wrap items-center gap-2">
                <span dir="ltr" className="mono min-w-0 flex-1 text-[12.5px] leading-snug wrap-anywhere" style={{ color: 'var(--text)', textAlign: 'start' }}>{serverShown(l) || maskLink(l)}</span>
                <button type="button" disabled={!!(state && state.testing)} onClick={() => use(l)}
                        aria-label={`${t('ownServerUseThis')}: ${serverShown(l) || ''}`}
                        className="btn btn-ghost flex-[0_0_auto] rounded-[var(--radius-sm)] px-3 py-1.5 text-[12.5px] font-semibold">
                  {t('ownServerUseThis')}
                </button>
                <button type="button" disabled={!!(state && state.testing)} onClick={() => onRemove(l)}
                        aria-label={`${t('ownServerRemove')}: ${serverShown(l) || ''}`}
                        className="btn btn-ghost flex-[0_0_auto] rounded-[var(--radius-sm)] px-3 py-1.5 text-[12.5px] font-medium">
                  {t('ownServerRemove')}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/* "Share my connection" (electron/share.js): off until turned on, with
 * what it means said first. On: a link per way in (the internet's, where
 * the router opened one; this network's), each to copy; what the router
 * said; who is connected now; and a new link, which ends the old one. */
function ShareConnection({ onChange }) {
  const { t } = useLanguage();
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () => window.electron?.getShareStatus?.().then((s) => { if (alive && s) setSt((p) => (p && p.error && !s.on ? { ...s, error: p.error } : s)); }).catch(() => {});
    load();
    const iv = setInterval(load, 3000);
    return () => { alive = false; clearInterval(iv); };
  }, []);
  // After each change, and again a moment later: what the router said
  // comes a little after.
  const refresh = () => window.electron?.getShareStatus?.().then((s) => s && setSt((p) => (p && p.error && !s.on ? { ...s, error: p.error } : s))).catch(() => {});
  const set = async (on) => {
    setBusy(true);
    try { const s = await window.electron.setShare(on); setSt(s); onChange(!!(s && s.on)); } catch {}
    setBusy(false);
    setTimeout(refresh, 1500);
  };
  const renew = async () => {
    setBusy(true);
    try { setSt(await window.electron.newShareLink()); } catch {}
    setBusy(false);
    setTimeout(refresh, 1500);
  };
  const copy = async (link) => {
    let ok = false;
    try { ok = !!(await window.electron?.copyText?.(link)); } catch {}
    if (!ok) { try { await navigator.clipboard.writeText(link); ok = true; } catch {} }
    if (ok) { setCopied(link); setTimeout(() => setCopied(null), 2000); }
  };
  const on = !!(st && st.on);
  const upnp = on && (st.upnp === 'trying' ? t('shareUpnpTrying') : st.upnp === 'private' ? t('shareUpnpPrivate')
    : st.upnp === 'none' ? t('shareUpnpNone', { port: st.port }) : null);

  return (
    <div>
      <p className="mb-1 text-[12.5px] leading-snug" style={{ color: 'var(--text-dim)' }}>{t('shareDesc')}</p>
      <Toggle label={t('shareOn')} checked={on} disabled={busy || !st} onChange={set} />
      {st && st.error && !on && (
        <p className="mt-1 flex items-start gap-1.5 text-[12px] leading-snug wrap-anywhere" style={{ color: 'var(--warn)' }}>
          <AlertTriangleIcon className="mt-[1px] h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0">{t('shareFailed', { error: st.error })}</span>
        </p>
      )}
      {on && (
        <div className="mt-1 flex flex-col gap-3" aria-live="polite">
          {st.links.map((l) => (
            <div key={l.link}>
              <p className="text-[12.5px] font-medium leading-snug" style={{ color: 'var(--text)' }}>
                {t(l.where === 'internet' ? 'shareLinkInternet' : 'shareLinkNetwork', { address: l.address })}
              </p>
              <div className="mt-1 flex gap-2">
                <input readOnly value={l.link} dir="ltr" aria-label={t(l.where === 'internet' ? 'shareLinkInternet' : 'shareLinkNetwork', { address: l.address })}
                       onFocus={(e) => e.target.select()} className="field mono min-w-0 flex-1 px-3 py-2 text-[12px]" style={{ textAlign: 'start' }} />
                <button type="button" onClick={() => copy(l.link)} className="btn btn-ghost flex-[0_0_auto] rounded-[var(--radius-sm)] px-3 py-1.5 text-[12.5px] font-semibold">
                  {copied === l.link ? t('supportCopied') : t('supportCopy')}
                </button>
              </div>
            </div>
          ))}
          {upnp && <p className="text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{upnp}</p>}
          {!st.protected && (
            <p className="flex items-start gap-1.5 text-[12px] leading-snug" style={{ color: 'var(--warn)' }}>
              <AlertTriangleIcon className="mt-[1px] h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0">{t('shareUnprotected')}</span>
            </p>
          )}
          <p className="text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('sharePeople', { people: st.people, open: st.open, total: st.total })}</p>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={renew} disabled={busy} className="btn btn-ghost flex-[0_0_auto] rounded-[var(--radius-sm)] px-3 py-1.5 text-[12.5px] font-semibold">
              {t('shareNewLink')}
            </button>
            <span className="min-w-0 flex-1 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('shareNewLinkDesc')}</span>
          </div>
        </div>
      )}
    </div>
  );
}

/* "Consoles and TVs" (electron/home-devices.js): off until turned on. On:
 * the one address to write in the device, where that is on each of them, and
 * the devices that are here. What stands in the way is one sentence; what
 * the system wants allowed is one button. */
// The menus as the devices' own English screens name them.
const HOME_MENUS = [
  ['PlayStation 5', 'Settings › Network › Settings › Set Up Internet Connection › (≡) Advanced Settings › DNS Settings'],
  ['PlayStation 4', 'Settings › Network › Set Up Internet Connection › Custom › DNS Settings'],
  ['Xbox', 'Settings › General › Network settings › Advanced settings › DNS settings'],
  ['Nintendo Switch', 'System Settings › Internet › Internet Settings › Change Settings › DNS Settings'],
  ['Samsung TV', 'Settings › General › Network › Network Status › IP Settings › DNS Setting'],
  ['LG TV', 'Settings › Network › Advanced Settings › Edit'],
  ['Android TV', 'Settings › Network & Internet › IP settings › Static › DNS 1, DNS 2'],
];
const HOME_PROBLEMS = { network: 'homeNoNetwork', port: 'homePort', declined: 'homeNeeds', needed: 'homeNeeds', denied: 'homeNeeds' };

function HomeDevices({ onChange }) {
  const { t } = useLanguage();
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () => window.electron?.getHomeDevices?.().then((s) => { if (alive && s) setSt(s); }).catch(() => {});
    load();
    const iv = setInterval(load, 3000);
    return () => { alive = false; clearInterval(iv); };
  }, []);
  const set = async (on) => {
    setBusy(true);
    try { const s = await window.electron.setHomeDevices(on); setSt(s); onChange(!!(s && s.on)); } catch {}
    setBusy(false);
  };
  const copy = async () => {
    let ok = false;
    try { ok = !!(await window.electron?.copyText?.(st.address)); } catch {}
    if (ok) { setCopied(true); setTimeout(() => setCopied(false), 2000); }
  };
  const on = !!(st && st.on);
  const problem = on && !busy ? st.problem : null;
  const key = problem && (HOME_PROBLEMS[problem.why] || 'homeFailed');
  const here = on && st.address ? st.devices.filter((d) => d.here) : [];
  return (
    <div data-home-devices>
      <p className="mb-1 text-[12.5px] leading-snug" style={{ color: 'var(--text-dim)' }}>{t('homeDesc')}</p>
      <Toggle label={t('homeOn')} checked={on} disabled={busy || !st} onChange={set} />
      {problem && (
        <div className="mb-2 mt-1">
          <p className="flex items-start gap-1.5 text-[12px] leading-snug" style={{ color: 'var(--warn)' }}>
            <AlertTriangleIcon className="mt-[1px] h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0">{t(key, { port: problem.port })}</span>
          </p>
          {key === 'homeNeeds' && (
            <button type="button" onClick={() => set(true)} className="btn btn-primary mt-2 rounded-[var(--radius-sm)] px-3.5 py-2 text-[13px] font-semibold">{t('homeAllow')}</button>
          )}
        </div>
      )}
      {on && st.address && (
        <div className="mb-2 mt-1 flex flex-col gap-3" aria-live="polite">
          <div>
            <p className="text-[12.5px] font-medium leading-snug" style={{ color: 'var(--text)' }}>{t('homeAddress')}</p>
            <div className="mt-1 flex gap-2">
              <input readOnly value={st.address} dir="ltr" aria-label={t('homeAddress')} onFocus={(e) => e.target.select()}
                     className="field mono min-w-0 flex-1 px-3 py-2 text-[15px] font-semibold" style={{ textAlign: 'start' }} />
              <button type="button" onClick={copy} className="btn btn-ghost flex-[0_0_auto] rounded-[var(--radius-sm)] px-3 py-1.5 text-[12.5px] font-semibold">
                {copied ? t('supportCopied') : t('supportCopy')}
              </button>
            </div>
            <p className="mt-1.5 text-[12.5px] leading-snug" style={{ color: 'var(--text-dim)' }}>{t('homeHow')}</p>
          </div>
          <details className="group">
            <summary className="cursor-pointer text-[12.5px] font-semibold leading-snug" style={{ color: 'var(--accent)' }}>{t('homeWhere')}</summary>
            <ul className="mt-2 flex flex-col gap-2">
              {HOME_MENUS.map(([name, way]) => (
                <li key={name} dir="ltr" className="text-[12px] leading-snug">
                  <span className="font-semibold" style={{ color: 'var(--text)' }}>{name}</span>
                  <span className="block wrap-anywhere" style={{ color: 'var(--text-faint)' }}>{way}</span>
                </li>
              ))}
            </ul>
          </details>
          {here.length === 0
            ? <p className="text-[12.5px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('homeNone')}</p>
            : (
              <ul className="flex flex-col gap-1.5">
                {here.map((d) => (
                  <li key={d.address} className="flex items-center gap-2 text-[13px] leading-snug">
                    <CheckCircleIcon className="h-4 w-4 shrink-0" style={{ color: 'var(--ok)' }} />
                    <span className="min-w-0 flex-1 font-medium" style={{ color: 'var(--text)' }}>{d.kind ? <bdi>{d.kind}</bdi> : t('homeDevice')}</span>
                    <span className="mono text-[12px]" dir="ltr" style={{ color: 'var(--text-faint)' }}>{d.address}</span>
                  </li>
                ))}
              </ul>
            )}
          {!st.protected && (
            <p className="flex items-start gap-1.5 text-[12px] leading-snug" style={{ color: 'var(--warn)' }}>
              <AlertTriangleIcon className="mt-[1px] h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0">{t('homeUnprotected')}</span>
            </p>
          )}
          <p className="text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('homeWarn')}</p>
        </div>
      )}
    </div>
  );
}

/* "Check my connection" (electron/line-check.js): one button, then where the
 * trouble is in one sentence, and what was measured under it. */
const LINE_SAYS = { good: 'lineGood', modem: 'lineBadModem', line: 'lineBadLine', voice: 'lineBadVoice', offline: 'noInternetBody' };
const LINE_SITES = { discord: 'Discord', roblox: 'Roblox', youtube: 'YouTube', instagram: 'Instagram' };
const LINE_STATES = { open: ['lineOpen', 'ok'], helped: ['lineHelped', 'ok'], blocked: ['lineBlocked', 'warn'], down: ['lineDown', 'warn'] };

function LineCheck() {
  const { t } = useLanguage();
  const [r, setR] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { setR((await window.electron?.checkLine?.()) || null); } catch { setR(null); }
    setBusy(false);
  };
  const time = (x) => (x ? [`${x.ms} ms`, x.jitter >= 1 ? `±${Math.round(x.jitter)}` : null, x.loss ? t('lineLost', { n: x.loss }) : null].filter(Boolean).join(' · ') : t('lineNoAnswer'));
  const one = (ms) => (typeof ms === 'number' ? `${ms} ms` : t('lineNoAnswer'));
  const rows = !r || r.verdict === 'offline' ? [] : [
    ...(r.modem ? [[t('lineModem'), time(r.modem), r.verdict === 'modem' ? 'warn' : 'ok']] : []),
    [t('lineNet'), time(r.net), r.verdict === 'line' ? 'warn' : 'ok'],
    ...(r.dns === undefined ? [] : [[t('lineDns'), one(r.dns), r.dns === null ? 'warn' : 'ok']]),
    [t('lineVoice'), one(r.voice), r.voice === null ? 'warn' : 'ok'],
    ...r.services.filter((s) => LINE_STATES[s.state]).map((s) => [LINE_SITES[s.id], t(LINE_STATES[s.state][0]), LINE_STATES[s.state][1]]),
  ];
  const fine = r && r.verdict === 'good';
  return (
    <div className="py-1.5" data-line-check>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="min-w-[180px] flex-1 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('lineCheckDesc')}</p>
        <button type="button" onClick={run} disabled={busy} className="btn btn-primary flex-[0_0_auto] rounded-[var(--radius-sm)] px-4 py-2.5 text-[14px] font-semibold">
          {busy && <SpinnerIcon className="spin h-4 w-4" />}
          <span>{busy ? t('testing') : t('test')}</span>
        </button>
      </div>
      {r && !busy && (
        <div className="mt-3 flex flex-col gap-2.5" aria-live="polite">
          <Notice tone={fine ? 'ok' : 'warn'} Icon={fine ? CheckCircleIcon : AlertTriangleIcon}>
            <p style={{ color: fine ? 'var(--ok)' : 'var(--text-dim)' }}>{t(r.verdict === 'line' && !r.modem ? 'lineBadNet' : LINE_SAYS[r.verdict])}</p>
          </Notice>
          {rows.length > 0 && (
            <ul className="flex flex-col">
              {rows.map(([name, value, tone]) => (
                <li key={name} className="flex items-baseline justify-between gap-3 border-b py-1.5 text-[13px] leading-snug last:border-b-0" style={{ borderColor: 'var(--line)' }}>
                  <span style={{ color: 'var(--text-dim)' }}>{name}</span>
                  <span className="min-w-0 text-end font-medium" style={{ color: tone === 'ok' ? 'var(--text)' : 'var(--warn)' }}><bdi>{value}</bdi></span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/* "Help people in censored countries" (electron/snowflake.js): a Snowflake
 * proxy for Tor, off until turned on; how many are helped now and since. */
function SnowflakeHelp({ onChange }) {
  const { t } = useLanguage();
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () => window.electron?.getSnowflakeStatus?.().then((s) => { if (alive && s) setSt(s); }).catch(() => {});
    load();
    const iv = setInterval(load, 3000);
    return () => { alive = false; clearInterval(iv); };
  }, []);
  const set = async (on) => {
    setBusy(true);
    setError(null);
    try {
      const s = await window.electron.setSnowflake(on);
      setSt(s);
      if (s && s.error) setError(s.error);
      onChange(!!(s && s.on));
    } catch {}
    setBusy(false);
  };
  const on = !!(st && st.on);
  const line = !on ? null
    : st.state === 'unreachable' ? t('snowflakeUnreachable')
      : st.state === 'serving' || st.total > 0 ? t('snowflakeCounts', { now: st.now, total: st.total })
        : st.state === 'waiting' ? t('snowflakeWaiting')
          : t('snowflakeStarting');
  return (
    <div>
      <p className="mb-1 text-[12.5px] leading-snug" style={{ color: 'var(--text-dim)' }}>{t('snowflakeDesc')}</p>
      <Toggle label={t('snowflakeOn')} checked={on} disabled={busy || !st} onChange={set} />
      {error && !on && (
        <p className="mt-1 flex items-start gap-1.5 text-[12px] leading-snug wrap-anywhere" style={{ color: 'var(--warn)' }}>
          <AlertTriangleIcon className="mt-[1px] h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0">{t('snowflakeFailed', { error })}</span>
        </p>
      )}
      {line && (
        <p className="mt-1 text-[12px] leading-snug" aria-live="polite"
           style={{ color: st.state === 'unreachable' ? 'var(--warn)' : 'var(--text-faint)' }}>{line}</p>
      )}
      {/* How, for whoever wants to know: Tor's Snowflake, and where what they
          open leaves from. */}
      <p className="mt-2 text-[11.5px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('snowflakeHow')}</p>
    </div>
  );
}

/* Settings' tabs, in order: their id and the locale key of their name. */
const SETTINGS_TABS = [
  { id: 'general', key: 'tabGeneral', Icon: SlidersIcon },
  { id: 'connection', key: 'tabConnection', Icon: RouteIcon },
  { id: 'sharing', key: 'tabSharing', Icon: ServerIcon },
  { id: 'app', key: 'tabApp', Icon: EyeIcon },
];

/* Where Shroudly keeps what it saves (electron/data-dir.js, issue #72): the
 * folder now, and the other places it can be. A change copies everything
 * there and restarts Shroudly; the old folder is left as it was. */
/* The last way out's Tor on this computer (issue #75): fetched the first
 * time a site needs it, or now, for someone who expects their connection
 * to the world to be cut before then. */
function TorPrepare({ t }) {
  const [st, setSt] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () => window.electron?.getTorStatus?.().then((x) => { if (alive && x) setSt(x); }).catch(() => {});
    load();
    const timer = setInterval(load, 1500);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  if (!st || !window.electron?.prepareTor) return null;
  // Windows 7 and 8: Tor no longer runs there; said instead of a button.
  if (st.unsupported) return <p className="m-0 pb-3 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t(st.unsupported === 'windows' ? 'lastResortOldWindows' : 'lastResortNoTor')}</p>;
  const busy = st.state === 'downloading';
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
      <p className="m-0 min-w-0 text-[12px] leading-snug" style={{ color: st.present ? 'var(--text-dim)' : 'var(--text-faint)' }}>
        {st.present ? t('lastResortPrepared') : busy ? t('lastResortDownloading', { progress: st.progress || 0 }) : t('lastResortNotYet')}
      </p>
      {!st.present && (
        <button type="button" disabled={busy} onClick={() => window.electron.prepareTor().catch(() => {})}
                className="btn btn-ghost inline-flex shrink-0 items-center gap-1.5 rounded-[8px] px-3 py-1.5 text-[12.5px] font-semibold">
          {busy && <SpinnerIcon className="spin h-3.5 w-3.5" />}
          <span>{t('lastResortPrepare')}</span>
        </button>
      )}
    </div>
  );
}

/* One's own Tor bridges (issue #128): pasted as they come, one per line;
 * the main process keeps what is a bridge (tor-route.js parseOwnBridges)
 * and says what it left out. Saved when the box is left. Their switch, shown
 * once there are some: off, they stay saved and Tor's usual ones are used. */
function TorOwnBridges({ t, value, off, onSaved, onSwitch }) {
  const [text, setText] = useState(null);
  const [note, setNote] = useState(null);
  const lines = Array.isArray(value) ? value : [];
  const id = 'tor-own-bridges';
  return (
    <div className="py-3">
      <label htmlFor={id} className="mb-1 block text-[12.5px] font-medium" style={{ color: 'var(--text)' }}>{t('torOwnBridges')}</label>
      <p className="mb-1.5 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('torOwnBridgesDesc')}</p>
      <textarea
        id={id}
        value={text == null ? lines.join('\n') : text}
        onChange={(e) => setText(e.target.value)}
        onBlur={async () => {
          if (text == null) return;
          try {
            const r = await window.electron?.setSetting?.('torOwnBridges', text);
            if (r && r.success) { onSaved(r.lines); setNote({ kept: r.lines.length, dropped: r.dropped || 0 }); }
          } catch {}
          setText(null);
        }}
        rows={4} spellCheck={false} dir="ltr"
        placeholder="obfs4 192.0.2.1:443 0123456789ABCDEF0123456789ABCDEF01234567 cert=… iat-mode=0"
        className="mono w-full resize-y rounded-[var(--radius-sm)] p-2.5 text-[12px] leading-relaxed outline-none"
        style={{ background: 'var(--surface-2)', border: '1px solid var(--line)', color: 'var(--text)' }}
      />
      {lines.length > 0 && (
        <Toggle label={t('torOwnBridgesUse')} desc={t('torOwnBridgesUseDesc')} checked={!off} onChange={(v) => onSwitch(!v)} />
      )}
      {note && note.kept > 0 && !off && (
        <p className="mt-1.5 text-[12px] leading-snug" style={{ color: 'var(--text-dim)' }}>{t('torOwnBridgesSaved', { count: note.kept })}</p>
      )}
      {note && note.dropped > 0 && (
        <p className="mt-1.5 flex items-start gap-2 text-[12px] leading-snug" style={{ color: 'var(--warn)' }}>
          <AlertTriangleIcon className="mt-[1px] h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0">{t('torOwnBridgesDropped', { count: note.dropped })}</span>
        </p>
      )}
    </div>
  );
}

/* The bridge store (electron/bridge-store.js): hundreds of Tor bridges,
 * renewed every 24 hours while the last way out is on, each kind's count,
 * when they were renewed, and Update to fetch them now. */
const STORE_KINDS = ['obfs4', 'webtunnel', 'vanilla', 'snowflake', 'meek'];
function storeAgo(at, language) {
  if (!at) return '';
  const sec = Math.max(0, Math.round((Date.now() - at) / 1000));
  try {
    if (sec < 45) return agoText(0, 'second', language, 'long');
    if (sec < 3600) return agoText(Math.round(sec / 60), 'minute', language, 'long');
    if (sec < 86400 * 2) return agoText(Math.round(sec / 3600), 'hour', language, 'long');
    return agoText(Math.round(sec / 86400), 'day', language, 'long');
  } catch { return ''; }
}
function TorBridgeStore({ t, language }) {
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const scanning = !!info?.scan?.scanning;
  useEffect(() => {
    let alive = true;
    const load = () => window.electron?.getBridgeStore?.().then((x) => { if (alive && x) setInfo(x); }).catch(() => {});
    load();
    // Each second while bridges are scanned: the count moves.
    const timer = setInterval(load, scanning ? 1000 : 30000);
    return () => { alive = false; clearInterval(timer); };
  }, [scanning]);
  if (!info) return null;
  const updating = busy || info.updating;
  const scan = info.scan || { good: {}, tried: 0 };
  const good = Object.values(scan.good).reduce((n, x) => n + x, 0);
  const total = STORE_KINDS.reduce((n, k) => n + (info.counts[k] || 0), 0);
  return (
    <div className="py-3" data-bridge-store>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="m-0 text-[12.5px] font-medium" style={{ color: 'var(--text)' }}>{t('torBridgeStore')}</p>
          <p className="m-0 mt-0.5 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('torBridgeStoreDesc')}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
        {window.electron?.scanBridges && (
          <button type="button" disabled={updating} data-bridge-scan
                  onClick={async () => { try { const r = await window.electron.scanBridges(!scanning); if (r) setInfo(r); } catch {} }}
                  className="btn btn-ghost inline-flex shrink-0 items-center gap-1.5 rounded-[8px] px-3 py-1.5 text-[12.5px] font-semibold">
            {scanning && <SpinnerIcon className="spin h-3.5 w-3.5" />}
            <span>{scanning ? t('torBridgeScanStop') : t('torBridgeScan')}</span>
          </button>
        )}
        <button type="button" disabled={updating || scanning}
                onClick={async () => { setBusy(true); try { const r = await window.electron.updateBridgeStore(); if (r) setInfo(r); } catch {} setBusy(false); }}
                className="btn btn-ghost inline-flex shrink-0 items-center gap-1.5 rounded-[8px] px-3 py-1.5 text-[12.5px] font-semibold">
          {updating && <SpinnerIcon className="spin h-3.5 w-3.5" />}
          <span>{updating ? t('torBridgeStoreUpdating') : t('torBridgeStoreUpdate')}</span>
        </button>
        </div>
      </div>
      {total > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5" dir="ltr">
          {STORE_KINDS.filter((k) => info.counts[k] > 0).map((k) => (
            <span key={k} className="num inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px]"
                  style={{ background: 'var(--surface-2)', border: '1px solid var(--line)', color: 'var(--text-dim)' }}>
              <span style={{ color: 'var(--text)' }}>{fmtInt(info.counts[k], language)}</span> {k}
            </span>
          ))}
        </div>
      )}
      <p className="m-0 mt-2 text-[12px] leading-snug" style={{ color: info.error ? 'var(--warn)' : 'var(--text-dim)' }}>
        {info.error ? t('torBridgeStoreFailed')
          : info.at ? t('torBridgeStoreUpdated', { time: storeAgo(info.at, language) })
          : t('torBridgeStoreNever')}
      </p>
      {(scanning || scan.tried > 0) && (
        <p className="m-0 mt-1 text-[12px] leading-snug" style={{ color: 'var(--text-dim)' }} data-bridge-scan-result aria-live="polite">
          {scanning ? t('torBridgeScanning', { done: fmtInt(scan.done, language), total: fmtInt(scan.total, language) })
            : good > 0 ? t('torBridgeScanDone', { good: fmtInt(good, language), total: fmtInt(scan.tried, language) })
            : t('torBridgeScanNone')}
        </p>
      )}
    </div>
  );
}

function DataFolder({ t }) {
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    let alive = true;
    window.electron?.getDataDir?.().then((d) => { if (alive && d) setInfo(d); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  if (!info) return null;
  const go = async (target) => {
    setBusy(true); setError(null);
    let r = null;
    try { r = await window.electron.setDataDir(target); } catch {}
    // Done: Shroudly restarts from the new folder.
    if (!r || !r.ok) { setError(t(r && r.error === 'unwritable' ? 'dataFolderUnwritable' : r && r.error === 'installed' ? 'dataFolderInstalled' : 'dataFolderFailed')); setBusy(false); }
  };
  const pick = async () => {
    let d = null;
    try { d = await window.electron.pickDataDir(); } catch {}
    if (d) go(d);
  };
  const btn = 'btn btn-ghost shrink-0 rounded-[8px] px-3 py-1.5 text-[12.5px] font-semibold';
  return (
    <div className="mt-3">
      <p className="m-0 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('dataFolderDesc')}</p>
      <p className="m-0 mt-1.5 text-[12px] leading-snug wrap-anywhere" style={{ color: 'var(--text-dim)' }} dir="ltr">
        {info.current}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={pick} className={btn}>{t('dataFolderChoose')}</button>
        {info.portable && info.how !== 'portable' && (
          <button type="button" disabled={busy} onClick={() => go('portable')} className={btn}>{t('dataFolderPortable')}</button>
        )}
        {info.how !== 'default' && (
          <button type="button" disabled={busy} onClick={() => go('default')} className={btn}>{t('dataFolderDefault')}</button>
        )}
        {busy && <SpinnerIcon className="spin h-3.5 w-3.5" />}
      </div>
      {error && <p role="status" className="m-0 mt-2 text-[12px] leading-snug" style={{ color: 'var(--warn)' }}>{error}</p>}
    </div>
  );
}

const routeOf = (v) => (v === 'listed' || v === 'proxy' ? v : 'all');

/* Under "Proxy only": the address the programs are set to, and its port,
 * which can be changed (another program may want the usual one). Shroudly
 * moves to a free port by itself when the one here is taken: the field
 * follows it. */
function ProxyOnlySetup({ t, active, port, onPort, onMoved }) {
  const [proxy, setProxy] = useState(null);
  const [text, setText] = useState(String(port));
  const id = useId();
  useEffect(() => { setText(String(port)); }, [port]);
  useEffect(() => {
    const took = (st) => { setProxy(st); if (st && st.code === 'proxy_only' && st.port) onMoved(st.port); };
    window.electron?.proxyStatus?.().then(took).catch(() => {});
    const off = window.electron?.onProxyStatus?.(took);
    return () => { if (typeof off === 'function') off(); };
  }, []);
  const done = async () => {
    const v = Number(text);
    if (v === port) { setText(String(port)); return; }
    if (!Number.isInteger(v) || v < 1024 || v > 65535 || !(await onPort(v))) setText(String(port));
  };
  const now = active && proxy && proxy.code === 'proxy_only' ? proxy : { port };
  return (
    <div className="mt-3 flex flex-col gap-3">
      <ProxyAddress proxy={now} t={t} />
      <div className="flex items-center gap-3">
        <label htmlFor={id} className="text-[13px] font-medium">{t('proxyPort')}</label>
        <input id={id} data-proxy-port className="field mono w-28 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-[13px] outline-none"
               style={{ color: 'var(--text)' }} dir="ltr" inputMode="numeric" maxLength={5} value={text}
               onChange={(e) => setText(e.target.value.replace(/\D/g, ''))}
               onBlur={done} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
      </div>
    </div>
  );
}

export default function SettingsPanel({ active = false, version = '', initialTab = 'general' }) {
  const { language, setLanguage, t, availableLanguages, locale, isRTL } = useLanguage();
  const strategyLabelId = useId();
  const languageLabelId = useId();
  const reportOn = useReportOffered();
  const [reportOpen, setReportOpen] = useState(false);
  const [testHost, setTestHost] = useState('');
  // macOS has a menu bar where the others have a tray: said so (ML-13).
  const [isMac, setIsMac] = useState(false);
  useEffect(() => { setIsMac(window.electron?.platform === 'darwin'); }, []);
  const [testing, setTesting] = useState(null);       // host being tested
  const [testNote, setTestNote] = useState(null);     // 'needsProtection' | 'noAnswer'
  const [startingTest, setStartingTest] = useState(false);
  const [probeResult, setProbeResult] = useState(null);
  const [advInfo, setAdvInfo] = useState({ available: false, active: false, reason: null, reasonCode: null });
  const [repairState, setRepairState] = useState(null);   // 'busy' | { missing, flushed, restarted }
  const [advBusy, setAdvBusy] = useState(false);
  const [advError, setAdvError] = useState(null);
  const testingRef = useRef(null);
  const timeoutRef = useRef(null);
  const [settings, setSettings] = useState({
    strategyId: 'auto', autoMode: true, dnsProtection: true, preferIpv6: false, routeMode: 'all',
    autoStart: false, minimizeToTray: true, showNotifications: true, askByItself: true,
  });
  // null while unknown; false greys out "Prefer IPv6" on IPv4-only networks
  const [ipv6Ok, setIpv6Ok] = useState(null);
  // Discord app mode: shown only where the Discord app has been used
  const [discord, setDiscord] = useState({ installed: false, on: false });
  // Games and apps mode: shown on the systems where it works (Windows, macOS)
  const [apps, setApps] = useState({ available: false, on: false, store: false });
  // Microsoft Store apps: shown on Windows only
  const [storeApps, setStoreApps] = useState({ available: false, on: false });
  const [defaultList, setDefaultList] = useState([]);
  const [siteText, setSiteText] = useState(null);   // textarea draft (null until loaded)
  const [badEntries, setBadEntries] = useState([]); // lines dropped as unusable
  const [allowText, setAllowText] = useState(null);  // ad blocking exceptions draft
  const [look, setLook] = useState(DEFAULT_LOOK);

  const [logoAccent, setLogoAccentOn] = useState(false);
  useEffect(() => { setLook(readAppearance()); setLogoAccentOn(readLogoAccent()); }, []);
  const setAppearance = (next) => { const v = { ...look, ...next }; setLook(v); applyAppearance(v); };
  const logo = useLogo();

  // The automatic list, and when it was last built; it can change while the
  // window is open.
  const [listInfo, setListInfo] = useState(null);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.electron?.defaultSiteList) return undefined;
    const load = () => {
      window.electron.defaultSiteList().then((l) => Array.isArray(l) && setDefaultList(l)).catch(() => {});
      window.electron.siteListInfo?.().then(setListInfo).catch(() => {});
    };
    load();
    window.electron.onSiteListChanged?.(load);
    return () => window.electron.removeSiteListListener?.();
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.electron?.ipv6Available) return;
    window.electron.ipv6Available().then(setIpv6Ok).catch(() => {});
  }, []);

  useEffect(() => {
    const load = () => window.electron?.discordStatus?.()
      .then((d) => setDiscord({ installed: !!d?.installed, on: d?.mode === true }))
      .catch(() => {});
    load();
    // The autopilot may turn the mode on by itself: the switch follows.
    const off = window.electron?.onDiscordState?.(load);
    return () => { if (typeof off === 'function') off(); };
  }, []);

  async function setDiscordMode(on) {
    setDiscord((d) => ({ ...d, on }));
    try {
      const r = await window.electron.discordSet(on);
      if (!r?.success) setDiscord((d) => ({ ...d, on: !on }));
    } catch { setDiscord((d) => ({ ...d, on: !on })); }
  }

  const loadApps = (running) => window.electron?.appsStatus?.({ running: running === true })
    .then((a) => setApps({ available: !!a?.available, on: a?.mode === true, store: !!a?.storeEdition }))
    .catch(() => {});
  useEffect(() => {
    loadApps(true);
    const off = window.electron?.onAppsState?.(() => loadApps());
    return () => { if (typeof off === 'function') off(); };
  }, []);
  async function setAppMode(on) {
    setApps((a) => ({ ...a, on }));
    try {
      const r = await window.electron.appsSet(on);
      if (!r?.success) setApps((a) => ({ ...a, on: !on }));
    } catch { setApps((a) => ({ ...a, on: !on })); }
  }

  useEffect(() => {
    const load = () => window.electron?.storeAppsStatus?.()
      .then((s) => setStoreApps({ available: !!s?.available, on: s?.on === true }))
      .catch(() => {});
    load();
    // The autopilot turns it on by itself: the switch follows.
    const off = window.electron?.onStoreAppsState?.(load);
    return () => { if (typeof off === 'function') off(); };
  }, []);
  async function setStoreAppsMode(on) {
    setStoreApps((a) => ({ ...a, on }));
    try {
      const r = await window.electron.storeAppsSet(on);
      // Turning it on needs the system's permission; declined, it stays off.
      if (on && !r?.success) setStoreApps((a) => ({ ...a, on: false }));
    } catch { setStoreApps((a) => ({ ...a, on: !on })); }
  }

  useEffect(() => {
    (async () => {
      if (typeof window === 'undefined' || !window.electron?.getAllSettings) return;
      try {
        const all = await window.electron.getAllSettings();
        setSettings((p) => ({ ...p, ...all }));
        if (Array.isArray(all.siteList)) setSiteText(all.siteList.join('\n'));
      } catch {}
    })();
  }, []);

  // Whatever the autopilot turns on by itself shows here as it happens.
  useEffect(() => {
    const offAdv = window.electron?.onAdvancedState?.(() => {
      window.electron.advancedAvailable?.().then((i) => i && setAdvInfo(i)).catch(() => {});
    });
    const off = window.electron?.onAutoNotice?.(() => {
      window.electron.advancedAvailable?.().then((i) => i && setAdvInfo(i)).catch(() => {});
      window.electron.getAllSettings?.().then((all) => all && setSettings((p) => ({ ...p, ...all }))).catch(() => {});
    });
    return () => { if (typeof off === 'function') off(); if (typeof offAdv === 'function') offAdv(); };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.electron) return undefined;
    window.electron.advancedAvailable?.().then((i) => i && setAdvInfo(i)).catch(() => {});
    window.electron.onProbeResult?.((p) => {
      // Only show results for the host the user is testing here (auto mode
      // probes other sites in the background).
      const want = testingRef.current;
      if (!want || !p?.host || normalizeHost(p.host) !== want) return;
      clearTimeout(timeoutRef.current);
      testingRef.current = null;
      setTesting(null);
      setProbeResult(p);
    });
    return () => {
      clearTimeout(timeoutRef.current);
      window.electron.removeProbeListener?.();
    };
  }, []);

  // Resolves false when the change was refused (and put back).
  async function save(key, value) {
    const before = settings[key];
    setSettings((p) => ({ ...p, [key]: value }));
    if (typeof window !== 'undefined' && window.electron?.setSetting) {
      try {
        const r = await window.electron.setSetting(key, value);
        if (r && r.success === false) { setSettings((p) => ({ ...p, [key]: before })); return false; }
      } catch { setSettings((p) => ({ ...p, [key]: before })); return false; }
    }
    return true;
  }
  // Start at sign-in that the system would not take (a folder that cannot
  // be written, a policy): said under the switch, which went back off with
  // nothing said.
  const [autoStartRefused, setAutoStartRefused] = useState(false);
  const setAutoStartSetting = async (v) => {
    setAutoStartRefused(false);
    if (!(await save('autoStart', v)) && v) setAutoStartRefused(true);
  };

  async function onStrategyChange(id) {
    const s = STRATEGIES.find((x) => x.id === id) || STRATEGIES[0];
    setSettings((p) => ({ ...p, strategyId: s.id, autoMode: s.auto }));
    if (typeof window !== 'undefined' && window.electron?.setSetting) {
      try {
        await window.electron.setSetting('strategyId', s.id);
        await window.electron.setSetting('strategy', s.spec);
        await window.electron.setSetting('autoMode', s.auto);
      } catch {}
    }
  }
  /* What the list shows. Auto mode on is "Auto", whatever technique an
   * earlier version kept beside it (it is only where the search starts);
   * off with "Auto" picked is the technique Auto starts from, alone. */
  const shownStrategy = settings.autoMode !== false ? 'auto'
    : settings.strategyId === 'auto' || !STRATEGIES.some((x) => x.id === settings.strategyId) ? 'split-sni' : settings.strategyId;

  // The tab shown: the first each time Settings opens, which is also where
  // the tour points at the site test (Onboarding.js).
  const tabsId = useId();
  const [tab, setTab] = useState(SETTINGS_TABS.some((x) => x.id === initialTab) ? initialTab : 'general');
  // The tabs get their see-through ground only while the page scrolls under
  // them (globals.css .b-tabs[data-stuck]): once the title has gone up out
  // of the scrolling area.
  const titleRef = useRef(null);
  const tabsRef = useRef(null);
  useEffect(() => {
    const title = titleRef.current, tabs = tabsRef.current;
    if (!title || !tabs || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(([e]) => tabs.toggleAttribute('data-stuck', !e.isIntersecting),
      { root: document.getElementById('main') });
    io.observe(title);
    return () => io.disconnect();
  }, []);
  // Where Tor itself is blocked the user is among those who need the help:
  // helping others is not offered (helpNudge.js NOT_FROM, the main process
  // does not run it there either).
  const [helpHidden, setHelpHidden] = useState(false);
  useEffect(() => {
    let alive = true;
    window.electron?.getAppInfo?.().then((i) => { if (alive) setHelpHidden(NOT_FROM.includes(String(i?.homeCountry || '').toUpperCase())); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  // started: protection was just started for this test (the window's own
  // status may not have caught up yet).
  async function runTest(started = false) {
    const host = normalizeHost(testHost);
    if (!host || testing) return;
    setProbeResult(null);
    setAdvError(null);
    setTestNote(null);
    if (!active && !started) { setTestNote('needsProtection'); return; }
    if (typeof window === 'undefined' || !window.electron?.probeHost) return;
    testingRef.current = host;
    setTesting(host);
    clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => {
      if (testingRef.current !== host) return;
      testingRef.current = null;
      setTesting(null);
      setTestNote('noAnswer');
    }, PROBE_TIMEOUT_MS);
    try { await window.electron.probeHost(host); } catch {}
  }

  // Protection off: started from here, and the test then runs by itself.
  async function startAndTest() {
    if (!window.electron?.startDPI) return;
    setStartingTest(true);
    let ok = false;
    try { ok = !!(await window.electron.startDPI())?.success; } catch {}
    setStartingTest(false);
    if (ok) runTest(true);
  }

  async function refreshAdv() {
    try { const i = await window.electron.advancedAvailable(); if (i) setAdvInfo(i); } catch {}
  }

  async function enableAdvanced() {
    if (!window.electron?.startAdvanced) return;
    setAdvBusy(true);
    setAdvError(null);
    try {
      const r = await window.electron.startAdvanced();
      if (!r?.success) setAdvError(advErrorMessage(r, t));
    } catch (e) {
      setAdvError(advErrorMessage({ error: e?.message }, t));
    }
    await refreshAdv();
    setAdvBusy(false);
  }

  async function disableAdvanced() {
    if (!window.electron?.stopAdvanced) return;
    setAdvBusy(true);
    try { await window.electron.stopAdvanced(); } catch {}
    await refreshAdv();
    setAdvBusy(false);
  }

  const languageOptions = availableLanguages.map((l) => ({
    value: l.code,
    label: l.name,
    lang: l.locale,
    leading: (
      <span className="mono inline-flex h-[22px] min-w-[30px] shrink-0 items-center justify-center rounded-[6px] px-1 text-[10.5px] font-semibold uppercase tracking-wide"
            style={{ background: 'var(--surface-hover)', color: 'var(--text-dim)', border: '1px solid var(--line)' }}>
        {l.code}
      </span>
    ),
  }));

  const strategyOptions = STRATEGIES.map((s) => ({ value: s.id, label: t(s.labelKey) }));

  const probeShown = probeView(probeResult);
  const probeBlocked = probeShown.blocked;

  return (
    <div className="settings-page b-page b-page-list flex flex-col">
      <h1 ref={titleRef} className="b-title wrap-anywhere">{t('navSettings')}</h1>
      {/* Four tabs instead of one long page (2.6.48): what most people
          look for first, the connection's details, a server and sharing,
          and the app itself; the B design's underlined row, kept in sight
          while a long tab scrolls under it. */}
      <div ref={tabsRef} role="tablist" aria-label={t('navSettings')} className="b-tabs sticky top-0 z-10 flex items-end gap-x-4 sm:gap-x-5">
        {SETTINGS_TABS.map(({ id, key, Icon }) => (
          <button key={id} type="button" role="tab" id={`${tabsId}-${id}`} aria-selected={tab === id}
                  aria-controls={`${tabsId}-panel`} data-settings-tab={id} onClick={() => setTab(id)}
                  className="b-tab text-[13px] font-semibold leading-tight">
            <span className="b-tab-icon" aria-hidden><Icon className="h-[17px] w-[17px]" /></span>
            {t(key)}
          </button>
        ))}
      </div>
      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}`} className="flex flex-col gap-4">
      {tab === 'general' && (
        <>
        {/* The B design's first screen: starting, the look, updates. */}
        <Section title={t('settingsStartup')}>
          <div className="divide-y" style={{ borderColor: 'var(--line)' }}>
            <div className="-mx-4 px-4">
              <Toggle label={t('startOnBoot')} desc={t('startOnBootDesc')} checked={settings.autoStart} onChange={setAutoStartSetting} />
              {autoStartRefused && (
                <p role="status" className="pb-3 text-[12px] leading-snug" style={{ color: 'var(--warn)' }}>{t('startOnBootRefused', { logs: t('navLogs') })}</p>
              )}
            </div>
            <Toggle label={t(isMac ? 'minimizeToTrayMac' : 'minimizeToTray')} desc={t(isMac ? 'minimizeToTrayDescMac' : 'minimizeToTrayDesc')} checked={settings.minimizeToTray} onChange={(v) => save('minimizeToTray', v)} />
          </div>
        </Section>
        <Section title={t('appearance')}>
          <div className="divide-y" style={{ borderColor: 'var(--line)' }} data-theme-pick>
            <div className="-mx-4">
              <Select rowLabel={t('theme')} ariaLabel={t('theme')} value={look.theme || 'system'}
                      options={THEMES.map((id) => ({ value: id, label: t(id === 'system' ? 'themeSystem' : id === 'light' ? 'themeLight' : 'themeDark') }))}
                      onChange={(id) => setAppearance({ theme: id })} />
            </div>
            <div className="-mx-4">
              <Select rowLabel={<span id={languageLabelId}>{t('language')}</span>} ariaLabelledBy={languageLabelId}
                      value={language} options={languageOptions} onChange={setLanguage} />
            </div>
          </div>
        </Section>
        <Section title={t('settingsUpdates')}>
          <div className="divide-y" style={{ borderColor: 'var(--line)' }}>
            <Toggle label={t('autoUpdate')} desc={t('autoUpdateDesc')} checked={settings.autoUpdate !== false} onChange={(v) => save('autoUpdate', v)} />
            {version && (
              <div className="-mx-4 flex items-center justify-between gap-3 px-4 py-3">
                <span className="text-[14px]">{t('settingsVersion')}</span>
                <span className="b-stat" dir="ltr">{version}</span>
              </div>
            )}
          </div>
        </Section>
        {reportOn && (
          <button type="button" onClick={() => setReportOpen(true)} data-report-link
                  className="b-btn-outline flex w-full items-center justify-center gap-2 px-4 py-3 text-[13px] font-semibold">
            <FlagIcon className="h-4 w-4" />
            <span className="min-w-0 wrap-anywhere">{t('settingsReport')}</span>
          </button>
        )}
        {reportOpen && <ReportDialog onClose={() => setReportOpen(false)} />}

        <Section title={t('lineCheck')}>
          <LineCheck />
        </Section>

        {/* Test a site */}
        <Section title={t('testSite')}>
          <p className="mb-3 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('testSiteDesc')}</p>
          {/* The tour points at the field itself: the whole section, with a
              result in it, could be taller than the room its card has. */}
          <form
            data-tour="sitetest"
            className="flex flex-wrap gap-2"
            onSubmit={(e) => { e.preventDefault(); runTest(); }}
          >
            <input
              value={testHost}
              onChange={(e) => setTestHost(e.target.value)}
              placeholder={t('testPlaceholder')}
              aria-label={t('testSite')}
              dir="ltr"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              inputMode="url"
              className="field min-w-[150px] flex-[1_1_180px] px-3.5 py-2.5 text-[14px]"
              style={{ textAlign: 'start' }}
            />
            <button
              type="submit"
              disabled={!testHost.trim() || !!testing}
              className="btn btn-primary flex-[0_0_auto] rounded-[var(--radius-sm)] px-4 py-2.5 text-[14px] font-semibold"
            >
              {testing && <SpinnerIcon className="spin h-4 w-4" />}
              <span>{testing ? t('testing') : t('test')}</span>
            </button>
          </form>

          {testNote === 'needsProtection' && (
            <div className="mt-3">
              <Notice tone="info" Icon={InfoIcon}>
                <p style={{ color: 'var(--text-dim)' }}>{t('testNeedsProtection')}</p>
                <button type="button" onClick={startAndTest} disabled={startingTest}
                        className="btn btn-primary mt-2.5 rounded-[9px] px-3.5 py-2 text-[13px] font-semibold">
                  {startingTest && <SpinnerIcon className="spin h-4 w-4" />}
                  <span>{startingTest ? t('starting') : t('start')}</span>
                </button>
              </Notice>
            </div>
          )}
          {testNote === 'noAnswer' && (
            <div className="mt-3"><Notice tone="warn" Icon={AlertTriangleIcon}><p style={{ color: 'var(--text-dim)' }}>{t('probeNoAnswer')}</p></Notice></div>
          )}

          {probeResult && (
            <div className="mt-3 flex flex-col gap-2" aria-live="polite">
              {probeShown.refused && (
                <Notice tone="warn" Icon={AlertTriangleIcon}>
                  <p className="mb-1 font-semibold" style={{ color: 'var(--warn)' }}>{t(probeResult.service === 'stall' ? 'probeStallTitle' : 'probeServiceTitle', { host: probeResult.host })}</p>
                  <p className="text-[12.5px]" style={{ color: 'var(--text-dim)' }}>{t(probeResult.service === 'stall' ? 'probeStallBody' : 'probeServiceBody', { host: probeResult.host })}</p>
                  {probeResult.service !== 'stall' && !settings.ownServer && (
                    <p className="mt-1 text-[12.5px]" style={{ color: 'var(--text-dim)' }}>{abroadHint(t, isRTL)}</p>
                  )}
                </Notice>
              )}
              {probeShown.works && probeResult.strategy === 'none' && (
                <Notice tone={probeResult.dns_blocked ? 'ok' : 'info'} Icon={probeResult.dns_blocked ? CheckCircleIcon : InfoIcon}>
                  <p style={{ color: probeResult.dns_blocked ? 'var(--ok)' : 'var(--text-dim)' }}>
                    {probeResult.dns_blocked
                      ? t('probeDnsBlocked', { host: probeResult.host })
                      : t('probeNotBlocked', { host: probeResult.host })}
                  </p>
                </Notice>
              )}
              {probeShown.works && probeResult.strategy !== 'none' && (
                <Notice tone="ok" Icon={CheckCircleIcon}>
                  <p style={{ color: 'var(--ok)' }}>
                    {t('probeWorks', { host: probeResult.host })}
                  </p>
                </Notice>
              )}
              {probeBlocked && (
                <Notice tone="warn" Icon={AlertTriangleIcon}>
                  <p className="mb-1 font-semibold" style={{ color: 'var(--warn)' }}>{t('probeBlockedTitle', { host: probeResult.host })}</p>
                  <WhyLine host={probeResult.host} className="mb-1.5 text-[12.5px]" />
                  {/* This test exercises the normal mode only. With Advanced mode on,
                      "still blocked" here says nothing about what the packet-level
                      engine is doing, and telling the user to try a mode that is
                      already running reads as the app contradicting itself. */}
                  <p className="mb-3 text-[12.5px]" style={{ color: 'var(--text-dim)' }}>
                    {advInfo.active ? t('probeBlockedAdvancedOn', { host: probeResult.host }) : t('probeBlockedDesc')}
                  </p>
                  {advInfo.available ? (
                    advInfo.active ? (
                      <p className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--ok)' }}>
                        <CheckCircleIcon className="h-4 w-4" />
                        <span>{t('advancedOn')}</span>
                      </p>
                    ) : (
                      <div className="flex flex-col items-start gap-1.5">
                        <button
                          type="button"
                          onClick={enableAdvanced}
                          disabled={advBusy}
                          className="btn btn-warn rounded-[9px] px-3.5 py-2 text-[13px] font-semibold"
                        >
                          {advBusy ? <SpinnerIcon className="spin h-4 w-4" /> : <ZapIcon className="h-4 w-4" />}
                          <span>{advBusy ? t('starting') : t('tryAdvanced')}</span>
                        </button>
                        <p className="flex items-start gap-1.5 text-[12px]" style={{ color: 'var(--text-faint)' }}>
                          <ShieldAlertIcon className="mt-[1px] h-3.5 w-3.5" />
                          <span className="min-w-0">{t('advancedAdminHint')}</span>
                        </p>
                      </div>
                    )
                  ) : !NO_ADVANCED_HERE.includes(advInfo.reasonCode) && (
                    <p className="flex items-start gap-1.5 text-[12.5px]" style={{ color: 'var(--text-dim)' }}>
                      <InfoIcon className="mt-[1px] h-3.5 w-3.5" style={{ color: 'var(--text-faint)' }} />
                      <span className="min-w-0">{advReasonText(advInfo, t)}</span>
                    </p>
                  )}
                </Notice>
              )}
            </div>
          )}

          {/* Always here, not only after a site test says "still blocked": on
              networks that let the handshake through and cut the rest,
              the test says the site works, and the one mode that helps would
              otherwise never be shown. Not where this system has no Advanced
              mode at all (macOS): a row to say it cannot be had is only one
              more thing to read (ML-9). Not while a result above offers it
              already (two of the same button) or says the site itself refuses
              (no mode changes that), nor with protection off: it is part of
              protection, and the screen would say "Not protected" while it
              ran. */}
          {active && !advInfo.active && !probeBlocked && !probeShown.refused && !NO_ADVANCED_HERE.includes(advInfo.reasonCode) && (
            <div className="mt-4 rounded-[var(--radius-sm)] p-3" style={{ background: 'var(--surface-2)', border: '1px solid var(--line)' }}>
              <p className="flex items-center gap-1.5 text-[13.5px] font-semibold" style={{ color: 'var(--text)' }}>
                <ZapIcon className="h-4 w-4" style={{ color: advInfo.available ? 'var(--warn)' : 'var(--text-faint)' }} />
                <span>{t('advancedRowTitle')}</span>
              </p>
              <p className="mt-1 text-[12.5px] leading-snug" style={{ color: 'var(--text-dim)' }}>{t('advancedRowDesc')}</p>
              {advInfo.available ? (
                <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <button type="button" onClick={enableAdvanced} disabled={advBusy}
                          className="btn btn-warn rounded-[9px] px-3.5 py-2 text-[13px] font-semibold">
                    {advBusy ? <SpinnerIcon className="spin h-4 w-4" /> : <ZapIcon className="h-4 w-4" />}
                    <span>{advBusy ? t('starting') : t('advancedTurnOn')}</span>
                  </button>
                  <span className="flex items-start gap-1.5 text-[12px]" style={{ color: 'var(--text-faint)' }}>
                    <ShieldAlertIcon className="mt-[1px] h-3.5 w-3.5" />
                    <span className="min-w-0">{t('advancedAdminHint')}</span>
                  </span>
                </div>
              ) : (
                <p className="mt-2 flex items-start gap-1.5 text-[12px]" style={{ color: 'var(--text-faint)' }}>
                  <InfoIcon className="mt-[1px] h-3.5 w-3.5" />
                  <span className="min-w-0">{advReasonText(advInfo, t)}</span>
                </p>
              )}
            </div>
          )}

          {advError && (
            <div className="mt-3">
              <Notice tone={advError.tone} Icon={advError.tone === 'warn' ? AlertTriangleIcon : XCircleIcon}>
                <p style={{ color: advError.tone === 'warn' ? 'var(--warn)' : 'var(--danger)' }}>{advError.text}</p>
              </Notice>
            </div>
          )}

          {advInfo.active && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-[var(--radius-sm)] p-3"
                 style={{ background: 'var(--ok-soft)', border: '1px solid var(--ok-line)' }}>
              <span className="flex min-w-0 flex-1 items-start gap-2 text-[12.5px] leading-snug" style={{ color: 'var(--ok)' }}>
                <ZapIcon className="mt-[1px] h-4 w-4" />
                <span className="min-w-0">{t('advancedActive')}</span>
              </span>
              <button
                type="button"
                onClick={disableAdvanced}
                disabled={advBusy}
                className="btn btn-ghost rounded-full px-3 py-1.5 text-[12px] font-medium"
              >
                {advBusy && <SpinnerIcon className="spin h-3.5 w-3.5" />}
                <span>{t('advancedTurnOff')}</span>
              </button>
            </div>
          )}

          {/* Advanced mode with every start of Shroudly, the one at sign-in
              too (not only within this run, advanced-protection.js): one
              permission prompt each time, never over a full-screen game. */}
          {(advInfo.available || advInfo.active) && (
            <div className="mt-3">
              <Toggle label={t('advancedAtLaunch')} desc={t('advancedAtLaunchDesc')}
                      checked={settings.advancedAtLaunch === true} onChange={(v) => save('advancedAtLaunch', v)} />
            </div>
          )}
        </Section>

        {/* The modes for apps that ignore the system proxy: in sight, as the
            notices that say "turn it on in Settings" expect. Shown where at
            least one of them exists on this system. */}
        {(discord.installed || apps.available || storeApps.available) && (
          <Section title={t('androidAppsSection')}>
            <div className="divide-y" style={{ borderColor: 'var(--line)' }}>
              {discord.installed && (
                <Toggle label={t('discordModeLabel')} desc={t('discordModeDesc')}
                        checked={discord.on} onChange={setDiscordMode} />
              )}
              {/* Shroudly turns this on by itself when Roblox is blocked
                  (autopilot.js); the switch is for whoever wants it either way. */}
              {apps.available && (
                <div>
                <Toggle label={t('appModeLabel')} desc={t('appModeDesc')}
                        checked={apps.on} onChange={setAppMode} />
                {apps.on && apps.store && (
                  <p className="pb-3 text-[12px] leading-snug" style={{ color: 'var(--warn)' }}>{t('appStoreEdition')}</p>
                )}
                </div>
              )}
              {/* Windows: Shroudly lets Store apps reach it by itself
                  (store-apps.js); off takes its exemptions out again. */}
              {storeApps.available && (
                <Toggle label={t('storeAppsLabel')} desc={t('storeAppsDesc')}
                        checked={storeApps.on} onChange={setStoreAppsMode} />
              )}
            </div>
          </Section>
        )}
        </>
      )}
      {tab === 'connection' && (
        <>
        <Section title={t('dpiBypassTechniques')}>
          <p id={strategyLabelId} className="mb-1.5 text-[12px] font-medium" style={{ color: 'var(--text-faint)' }}>{t('strategy')}</p>
          <div className="mb-2">
            <Select
              value={shownStrategy}
              options={strategyOptions}
              onChange={onStrategyChange}
              ariaLabelledBy={strategyLabelId}
            />
          </div>

          <div className="divide-y" style={{ borderColor: 'var(--line)' }}>
            <Toggle label={t('dnsProtection')} desc={t('dnsProtectionDesc')} checked={settings.dnsProtection !== false} onChange={(v) => save('dnsProtection', v)} />
            {settings.dnsProtection !== false && (
              <DnsServer value={settings.customDns} onSave={(v) => save('customDns', v)} />
            )}
            <Toggle label={t('preferIpv6')}
                    desc={ipv6Ok === false ? t('ipv6Unavailable') : t('preferIpv6Desc')}
                    checked={settings.preferIpv6}
                    disabled={ipv6Ok === false && !settings.preferIpv6}
                    onChange={(v) => save('preferIpv6', v)} />
            {/* The last way out (electron/tor-route.js): on unless turned
                off; the user's own server, when set, carries everything. */}
            <Toggle label={t('lastResort')}
                    desc={settings.ownServer ? t('lastResortOwnServer') : `${t('lastResortDesc')} ${t('lastResortAsks')}`}
                    checked={settings.torLastResort === true}
                    onChange={(v) => save('torLastResort', v)} />
            {settings.torLastResort === true && !settings.ownServer && <TorPrepare t={t} />}
            {settings.torLastResort === true && !settings.ownServer && typeof window !== 'undefined' && window.electron?.getBridgeStore && (
              <TorBridgeStore t={t} language={language} />
            )}
            {settings.torLastResort === true && !settings.ownServer && typeof window !== 'undefined' && window.electron?.prepareTor && (
              <TorOwnBridges t={t} value={settings.torOwnBridges} off={settings.torOwnBridgesOff === true}
                             onSwitch={(v) => save('torOwnBridgesOff', v)}
                             onSaved={(v) => setSettings((p) => ({ ...p, torOwnBridges: v.length ? v : undefined, ...(v.length ? {} : { torOwnBridgesOff: undefined }) }))} />
            )}
          </div>

          {active && (
            <p className="mt-2 flex items-start gap-2 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>
              <InfoIcon className="mt-[1px] h-3.5 w-3.5" />
              <span className="min-w-0">{t('restartToApply')}</span>
            </p>
          )}
        </Section>
        {/* Routing: which sites go through Shroudly */}
        <Section title={t('routing')}>
          <Select
            value={routeOf(settings.routeMode)}
            options={[
              { value: 'listed', label: t('routeListed') },
              { value: 'all', label: t('routeAll') },
              { value: 'proxy', label: t('routeProxy') },
            ]}
            onChange={(v) => save('routeMode', v)}
          />
          <p className="mt-2 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>
            {t({ listed: 'routeListedDesc', all: 'routeAllDesc', proxy: 'routeProxyDesc' }[routeOf(settings.routeMode)])}
          </p>
          {settings.routeMode === 'proxy' && (
            <ProxyOnlySetup t={t} active={active} port={Number(settings.listenPort) || 10808}
                            onPort={(v) => save('listenPort', v)}
                            onMoved={(v) => setSettings((p) => ({ ...p, listenPort: v }))} />
          )}

          {settings.routeMode === 'listed' && (
            <div className="mt-3">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium" style={{ color: 'var(--text-faint)' }}>{t('siteListOwn')}</span>
              </div>
              <p className="mb-1.5 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>
                {t('siteListAuto', {
                  count: fmtInt(listInfo?.count || defaultList.length, locale),
                  date: listInfo?.generated ? dateText(listInfo.generated, locale) : '—',
                })}
                {' '}{t('siteListCustom')}
              </p>
              <textarea
                value={siteText == null ? (settings.siteList || []).join('\n') : siteText}
                onChange={(e) => setSiteText(e.target.value)}
                onBlur={() => {
                  // Nothing typed: the box shows the list in use, and leaving it
                  // must not save anything (an empty draft is not an empty list).
                  if (siteText == null) return;
                  const entries = siteText
                    .split(/[\s,]+/)
                    .map((d) => d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^\*?\./, '').replace(/\/.*$/, ''))
                    .filter(Boolean);
                  const list = [...new Set(entries.filter(isHostname))];
                  const dropped = [...new Set(entries.filter((d) => !isHostname(d)))];
                  setBadEntries(dropped);
                  // The box holds one's own sites only, added to the automatic
                  // list (engine-manager.js); only an actual edit saves.
                  const current = Array.isArray(settings.siteList) ? settings.siteList : [];
                  if (list.length === current.length && list.every((d, i) => d === current[i])) { setSiteText(null); return; }
                  setSiteText(list.join('\n'));   // show the cleaned list back
                  save('siteList', list.length ? list : null);
                }}
                spellCheck={false} rows={6} dir="ltr"
                placeholder={'discord.com\nroblox.com'}
                className="mono w-full resize-y rounded-[var(--radius-sm)] p-2.5 text-[12.5px] leading-relaxed outline-none"
                style={{ background: 'var(--surface-2)', border: '1px solid var(--line)', color: 'var(--text)' }}
              />
              {badEntries.length > 0 && (
                <p className="mt-1.5 flex items-start gap-2 text-[12px] leading-snug" style={{ color: 'var(--warn)' }}>
                  <AlertTriangleIcon className="mt-[1px] h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 wrap-anywhere">
                    {t('siteListDropped', { entries: badEntries.slice(0, 4).join(', ') + (badEntries.length > 4 ? '…' : '') })}
                  </span>
                </p>
              )}
              <p className="mt-1.5 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('siteListHint')}</p>
            </div>
          )}

          {active && (
            <p className="mt-2 flex items-start gap-2 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>
              <InfoIcon className="mt-[1px] h-3.5 w-3.5" />
              <span className="min-w-0">{t('routeAppliesNow')}</span>
            </p>
          )}
        </Section>
        <Section title={t('adBlockSection')}>
          <div className="divide-y" style={{ borderColor: 'var(--line)' }}>
            <Toggle label={t('adBlock')} desc={t('adBlockDesc')} checked={settings.adBlock === true} onChange={(v) => save('adBlock', v)} />
            {settings.adBlock === true && (
              <div className="py-2.5">
                <p className="mb-1.5 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('adBlockAllowDesc')}</p>
                <textarea
                  aria-label={t('adBlockAllow')}
                  value={allowText == null ? (Array.isArray(settings.adBlockAllow) ? settings.adBlockAllow : []).join('\n') : allowText}
                  onChange={(e) => setAllowText(e.target.value)}
                  onBlur={() => {
                    if (allowText == null) return;
                    const list = [...new Set(allowText
                      .split(/[\s,]+/)
                      .map((d) => d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^\*?\./, '').replace(/\/.*$/, ''))
                      .filter(isHostname))];
                    setAllowText(null);
                    save('adBlockAllow', list);
                  }}
                  rows={3}
                  spellCheck={false}
                  placeholder="example.com"
                  className="mono w-full resize-y rounded-[var(--radius-sm)] p-2.5 text-[12.5px] leading-relaxed outline-none"
                  style={{ background: 'var(--surface-2)', border: '1px solid var(--line)', color: 'var(--text)' }}
                />
              </div>
            )}
          </div>
        </Section>
        </>
      )}
      {tab === 'sharing' && (
        <>
        <Section title={t('ownServer')}>
          <OwnServer
            value={settings.ownServer}
            list={settings.ownServers}
            onSave={async (v) => {
              const ok = await save('ownServer', v);
              // Kept in the list as the main process keeps it: newest first.
              if (ok && v) { const l = String(v).trim(); setSettings((p) => ({ ...p, ownServers: [l, ...(Array.isArray(p.ownServers) ? p.ownServers : []).filter((x) => x !== l)].slice(0, 10) })); }
              return ok;
            }}
            onRemove={async (v) => {
              let r = null;
              try { r = await window.electron?.setSetting?.('ownServerRemove', v); } catch {}
              if (r && r.success === false) return;
              setSettings((p) => ({ ...p, ownServers: (Array.isArray(p.ownServers) ? p.ownServers : []).filter((x) => x !== v), ...(p.ownServer === v ? { ownServer: null } : {}) }));
            }}
          />
        </Section>
        <Section title={t('home')}>
          <HomeDevices onChange={(on) => setSettings((p) => ({ ...p, homeDevicesOn: on }))} />
        </Section>
        <Section title={t('share')}>
          <ShareConnection onChange={(on) => setSettings((p) => ({ ...p, shareOn: on }))} />
        </Section>
        {!helpHidden && (
        <Section title={t('snowflake')}>
          <SnowflakeHelp onChange={(on) => setSettings((p) => ({ ...p, snowflakeOn: on }))} />
        </Section>
        )}
        </>
      )}
      {tab === 'app' && (
        <>
        {/* App */}
        <Section title={t('appSection')}>
          <div className="divide-y" style={{ borderColor: 'var(--line)' }}>
            <Toggle label={t(isMac ? 'showTrayIconMac' : 'showTrayIcon')} desc={t('showTrayIconDesc')} checked={settings.showTrayIcon !== false} onChange={(v) => save('showTrayIcon', v)} />
            <Toggle
              label={t('shareOnlineCount')}
              desc={t('shareOnlineCountDesc')}
              checked={settings.shareOnlineCount !== false}
              onChange={(v) => save('shareOnlineCount', v)}
            />
            <Toggle label={t('showNotifications')} desc={t('showNotificationsDesc')} checked={settings.showNotifications} onChange={(v) => save('showNotifications', v)} />
            {/* Off: no permission prompt is ever brought up by Shroudly on its
                own (Advanced mode, Microsoft Store apps); it says what needs
                which mode instead (issue #55). */}
            {/* macOS has neither Advanced mode nor Microsoft Store apps: nothing
                there to ask about. */}
            {!isMac && <Toggle label={t('askByItself')} desc={t('askByItselfDesc')} checked={settings.askByItself !== false} onChange={(v) => save('askByItself', v)} />}
          </div>
          {/* Repair: Shroudly's files checked, what it learned forgotten, its
              network settings set again (issue #46). */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <p className="m-0 min-w-[150px] flex-1 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('repairAppDesc')}</p>
            <button type="button" disabled={repairState === 'busy'}
                    onClick={async () => {
                      setRepairState('busy');
                      try { setRepairState(await window.electron?.repairApp?.() || null); } catch { setRepairState(null); }
                    }}
                    className="btn btn-ghost inline-flex shrink-0 items-center gap-1.5 rounded-[8px] px-3 py-1.5 text-[12.5px] font-semibold">
              {repairState === 'busy' && <SpinnerIcon className="spin h-3.5 w-3.5" />}
              <span>{t('repairApp')}</span>
            </button>
          </div>
          {repairState && repairState !== 'busy' && (
            <p className="m-0 mt-2 text-[12px] leading-snug" role="status"
               style={{ color: repairState.missing && repairState.missing.length ? 'var(--warn)' : 'var(--text-dim)' }}>
              {repairState.missing && repairState.missing.length
                ? (<>{t('repairFilesMissing', { files: repairState.missing.join(', ') })}{' '}
                    <a href="https://github.com/umutxyp/Shroudly/releases/latest" target="_blank" rel="noreferrer"
                       className="font-semibold underline">{t('repairDownload')}</a></>)
                : t('repairDone')}
            </p>
          )}
          {/* Every setting back to how a new install has it; the modes turned
              off properly first, then the app starts again. */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <p className="m-0 min-w-[150px] flex-1 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('resetSettingsDesc')}</p>
            <button type="button"
                    onClick={() => {
                      if (!window.confirm(t('resetSettingsConfirm'))) return;
                      // The colours and Liquid glass live in the window, not in
                      // the settings file: back to a new install's too.
                      setLogoAccent(false); setLogoAccentOn(false);
                      setAppearance(DEFAULT_LOOK);
                      chooseLogo('classic', false);
                      window.electron?.resetSettings?.();
                    }}
                    className="btn btn-ghost shrink-0 rounded-[8px] px-3 py-1.5 text-[12.5px] font-semibold">{t('resetSettings')}</button>
          </div>
          <DataFolder t={t} />
          {/* Quitting is otherwise only in the tray menu, which some desktops
              (stock GNOME) never show. Quitting restores every setting. */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <p className="m-0 min-w-[150px] flex-1 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('quitAppDesc')}</p>
            <button type="button" onClick={() => window.electron?.quitApp?.()}
                    className="btn btn-ghost shrink-0 rounded-[8px] px-3 py-1.5 text-[12.5px] font-semibold">{t('quitApp')}</button>
          </div>
        </Section>
        {/* Appearance: after what Shroudly does, not before it */}
        <Section title={t('appearanceMore')}>
          <p className="mb-3 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('accentColour')}</p>
          {/* A nine-column grid rather than a wrapping row: the swatches scale
              with the window instead of spilling into a stray second line at
              narrow widths, which read as a layout accident. */}
          <div className="grid grid-cols-9 gap-1.5 sm:gap-2.5">
            {ACCENTS.map((a, i) => {
              // Following the icon: its colour is the one marked.
              const on = (logoAccent ? (LOGO_ACCENT[logo] || 'sky') : look.accent) === a.id;
              return (
                <button
                  key={a.id}
                  type="button"
                  aria-label={t('accentSwatch', { n: i + 1, total: ACCENTS.length })}
                  aria-pressed={on}
                  onClick={() => { if (logoAccent) { setLogoAccent(false); setLogoAccentOn(false); } setAppearance({ accent: a.id }); }}
                  className="swatch relative aspect-square w-full rounded-full transition-transform duration-150 hover:scale-110"
                  style={{
                    background: a.swatch,
                    boxShadow: on
                      ? `0 0 0 2px var(--surface), 0 0 0 4px ${a.swatch}`
                      : 'inset 0 1px 0 rgba(255,255,255,.25)',
                  }}
                >
                  {on && <CheckIcon className="absolute inset-0 m-auto h-[14px] w-[14px]" style={{ color: 'rgba(0,0,0,.7)' }} />}
                </button>
              );
            })}
          </div>

          {/* The logo: the window's corner at once, and through the main
              process the window's icon, the taskbar and the Dock. Pictures,
              not names: twenty-four names in thirty-one languages would say
              less than the pictures do. */}
          <div className="mt-4 border-t pt-3" style={{ borderColor: 'var(--line)' }}>
            <p className="m-0 text-[13px] font-semibold" style={{ color: 'var(--text)' }}>{t('logoChoice')}</p>
            <p className="mb-3 mt-0.5 text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('logoChoiceDesc')}</p>
            {LOGO_GROUPS.map(([group, ids]) => (
              <div key={group} className="mb-3 last:mb-0">
                <p className="mb-1.5 text-[11.5px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-faint)' }}>
                  {t(group === 'styles' ? 'logoStyles' : group === 'days' ? 'logoDays' : 'logoCountries')}
                </p>
                <div className="grid grid-cols-6 gap-2 sm:grid-cols-9 sm:gap-2.5">
                  {ids.map((id) => {
                    const on = logo === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-label={t('logoSwatch', { n: LOGO_IDS.indexOf(id) + 1, total: LOGO_IDS.length })}
                        aria-pressed={on}
                        onClick={() => chooseLogo(id)}
                        className="swatch relative aspect-square w-full rounded-[22%] transition-transform duration-150 hover:scale-105"
                        style={{ boxShadow: on ? '0 0 0 2px var(--surface), 0 0 0 4px var(--accent)' : 'none' }}
                      >
                        <img src={logoSrc(id)} alt="" draggable={false} className="h-full w-full select-none rounded-[22%] object-contain" />
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <div className="mt-4 border-t pt-3" style={{ borderColor: 'var(--line)' }}>
            <Toggle
              label={t('logoAccent')}
              desc={t('logoAccentDesc')}
              checked={logoAccent}
              onChange={(v) => { setLogoAccent(v); setLogoAccentOn(v); }}
            />
          </div>

          <div className="mt-4 border-t pt-3" style={{ borderColor: 'var(--line)' }}>
            <Toggle
              label={t('glassSurface')}
              desc={t('glassSurfaceDesc')}
              checked={look.surface === 'glass'}
              onChange={(v) => setAppearance({ surface: v ? 'glass' : 'solid' })}
            />
          </div>
        </Section>
        </>
      )}
      </div>
    </div>
  );
}
