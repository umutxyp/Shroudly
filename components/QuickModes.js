'use client';

import { useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { AdsOffIcon, CpuIcon, GamepadIcon, MessageIcon, SpinnerIcon } from './icons';
import { advErrorMessage } from './SettingsPanel';

/* The quick switches beside the pages (the rail on a wide window, a row on
 * the Protection screen on a narrow one): ad blocking, games and apps,
 * Advanced mode and the Discord app, each only where this computer has it
 * (main.js modesShown). A press does what its switch in Settings does. */

const ICONS = { ads: AdsOffIcon, apps: GamepadIcon, advanced: CpuIcon, discord: MessageIcon };
const NAMES = { ads: 'modeAds', apps: 'modeGames', advanced: 'modeAdvanced', discord: 'modeDiscord' };

export default function QuickModes({ modes, onChanged, onMessage, variant = 'rail' }) {
  const { t } = useLanguage();
  const [busy, setBusy] = useState(null);
  const list = (Array.isArray(modes) ? modes : []).filter((m) => ICONS[m.id]);
  if (!list.length) return null;

  const flip = async (m) => {
    const e = window.electron;
    if (!e || busy) return;
    setBusy(m.id);
    const on = !m.on;
    try {
      if (m.id === 'ads') await e.setSetting('adBlock', on);
      else if (m.id === 'apps') await e.appsSet(on);
      else if (m.id === 'discord') await e.discordSet(on);
      else if (m.id === 'advanced') {
        if (on) {
          const r = await e.startAdvanced();
          if (!r?.success && onMessage) onMessage(advErrorMessage(r, t));
        } else await e.stopAdvanced();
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
