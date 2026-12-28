'use client';

import { useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { BrandIcon } from './brands';
import { AdsOffIcon, CpuIcon, GamepadIcon, SpinnerIcon } from './icons';
import { advErrorMessage } from './SettingsPanel';

/* The quick switches beside the pages (the rail on a wide window, a row on
 * the Protection screen on a narrow one): ad blocking, games and apps,
 * Advanced mode and the Discord app, each only where this computer has it
 * (main.js modesShown). A press does what its switch in Settings does. */

const DiscordIcon = (p) => <BrandIcon name="Discord" {...p} />;   // its own logo
const ICONS = { ads: AdsOffIcon, apps: GamepadIcon, advanced: CpuIcon, discord: DiscordIcon };
/* Said when one is pressed: that it is on and, under it, what it does; or that
 * it is off. */
const SAID = {
  ads: ['modeOnAds', 'modeOffAds'], apps: ['modeOnGames', 'modeOffGames'],
  advanced: ['modeOnAdvanced', 'modeOffAdvanced'], discord: ['modeOnDiscord', 'modeOffDiscord'],
};
const NAMES = { ads: 'modeAds', apps: 'modeGames', advanced: 'modeAdvanced', discord: 'modeDiscord' };

export default function QuickModes({ modes, active = false, onChanged, onMessage, variant = 'rail' }) {
  const { t } = useLanguage();
  const [busy, setBusy] = useState(null);
  const list = (Array.isArray(modes) ? modes : []).filter((m) => ICONS[m.id]);
  if (!list.length) return null;

  const flip = async (m) => {
    const e = window.electron;
    if (!e || busy) return;
    setBusy(m.id);
    const on = !m.on;
    let r = null;
    try {
      if (m.id === 'ads') r = await e.setSetting('adBlock', on);
      else if (m.id === 'apps') r = await e.appsSet(on);
      else if (m.id === 'discord') r = await e.discordSet(on);
      else if (m.id === 'advanced') {
        if (on) {
          r = await e.startAdvanced();
          if (!r?.success && onMessage) onMessage(advErrorMessage(r, t));
        } else r = await e.stopAdvanced();
      }
      // Only what has happened: a switch that could not be turned says why in its own notice.
      if (r?.success !== false && !(m.id === 'advanced' && on && !r?.success) && onMessage) {
        const [title, what] = t(SAID[m.id][on ? 0 : 1]).split('\n');
        // Ads and programs go through Shroudly only while protection is on.
        const note = [what, on && !active && m.id !== 'advanced' && t('modeWaits')].filter(Boolean).join(' ');
        onMessage({ text: title, note, tone: on ? 'success' : 'info' });
      }
    } catch (err) {
      if (m.id === 'advanced' && onMessage) onMessage(advErrorMessage({ error: err?.message }, t));
    }
    setBusy(null);
    if (onChanged) onChanged();
  };

  return (
    <div className={variant === 'rail' ? 'rail-modes' : 'chip-modes'} role="group" aria-label={t('quickSwitches')}>
      {list.map((m) => {
        const Icon = ICONS[m.id];
        const name = t(NAMES[m.id]);
        const label = `${name}: ${m.on ? t('orbOn') : t('orbOff')}`;
        return (
          <button key={m.id} type="button" role="switch" aria-checked={!!m.on} aria-label={label} title={label}
                  data-quick={m.id} disabled={busy === m.id} onClick={() => flip(m)}
                  className={variant === 'rail' ? 'rail-btn rail-mode' : 'b-chip quick-chip'}>
            <span className="relative flex">
              {busy === m.id ? <SpinnerIcon className="spin h-5 w-5" /> : <Icon className={variant === 'rail' ? 'h-5 w-5' : 'h-3.5 w-3.5'} />}
              {variant === 'rail' && m.on && <span aria-hidden className="mode-dot" />}
            </span>
            <span className={variant === 'rail' ? 'rail-label' : 'min-w-0 wrap-anywhere'}>{name}</span>
          </button>
        );
      })}
    </div>
  );
}
