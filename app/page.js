'use client';

import { useEffect, useState } from 'react';
import TitleBar from '../components/TitleBar';
import ControlPanel from '../components/ControlPanel';
import SettingsPanel from '../components/SettingsPanel';
import LogsPanel from '../components/LogsPanel';
import StatsPanel from '../components/StatsPanel';
import InfoPanel, { FollowSection } from '../components/InfoPanel';
import { Notices, NoticeSlot } from '../components/Notice';
import UpdateBanner from '../components/UpdateBanner';
import Popups from '../components/Popups';
import Onboarding from '../components/Onboarding';
import BlockedNotice from '../components/BlockedNotice';
import Appearance from '../components/Appearance';
import { SupportBanner, useSupport } from '../components/Support';
import { HelpBanner, useHelpNudge } from '../components/HelpBanner';
import { useWhatsNew } from '../components/WhatsNew';
import { useUpdate } from '../components/useUpdate';
import RoutesPanel from '../components/RoutesPanel';
import QuickModes from '../components/QuickModes';
import Toast from '../components/Toast';
import WorldMap from '../components/WorldMap';
import { ChartIcon, FileTextIcon, InfoIcon, RouteIcon, ShieldCheckIcon, SlidersIcon, UsersIcon } from '../components/icons';
import { useLanguage } from '../contexts/LanguageContext';

const CODESHARE_URL = 'https://codeshare.me';

/* "A {brand} product": the translation decides where the brand goes. */
function Footer({ t }) {
  const [before, after = ''] = t('footerProduct').split('{brand}');
  return (
    // Quietly under the floating tab bar, centred.
    <footer className="no-drag shrink-0 px-4 pb-1.5 pt-1 text-center text-[11px] leading-snug"
            style={{ color: 'var(--text-faint)' }}>
      {before}
      <a href={CODESHARE_URL} target="_blank" rel="noreferrer" dir="ltr"
         className="footer-link font-semibold" style={{ color: 'var(--text-dim)' }}>Codeshare</a>
      {after}
    </footer>
  );
}

export default function Home() {
  const [activeTab, setActiveTab] = useState('control');
  // Settings opened on one of its tabs (the Routes page's buttons).
  const [settingsTab, setSettingsTab] = useState('general');
  const openTab = (id) => { if (id === 'settings') setSettingsTab('general'); setActiveTab(id); };
  const openSettings = (tab) => { setSettingsTab(tab || 'general'); setActiveTab('settings'); };
  const [toast, setToast] = useState(null);
  const wide = useRail();
  const glass = useGlass();
  const { t, isLoaded } = useLanguage();
  const [dpiStatus, setDpiStatus] = useState({ active: false, stats: {} });
  const [version, setVersion] = useState(null);
  // Bumped to bring "Support Shroudly" into view (the card, the tray).
  const [supportFocus, setSupportFocus] = useState(0);
  const openSupport = () => { setActiveTab('info'); setSupportFocus((n) => n + 1); };
  const update = useUpdate();
  const support = useSupport();
  const help = useHelpNudge();
  const news = useWhatsNew();

  useEffect(() => { try { window.electron?.windowUp?.(); } catch {} }, []);

  useEffect(() => {
    const check = async () => {
      if (typeof window !== 'undefined' && window.electron?.getDPIStatus) {
        try { setDpiStatus(await window.electron.getDPIStatus()); } catch {}
      }
    };
    const loadInfo = async () => {
      if (typeof window !== 'undefined' && window.electron?.getAppInfo) {
        try { const i = await window.electron.getAppInfo(); if (i?.version) setVersion(i.version); } catch {}
      }
    };
    check(); loadInfo();
    if (typeof window !== 'undefined' && window.electron?.onDPIStatusChanged) {
      window.electron.onDPIStatusChanged(() => check());
    }
    const iv = setInterval(check, 1000);
    return () => {
      clearInterval(iv);
      if (typeof window !== 'undefined' && window.electron?.removeDPIStatusListener) {
        window.electron.removeDPIStatusListener();
      }
    };
  }, []);

  // The main process closes this window when it goes unused (main.js):
  // tell it about use, at most every 20 s, and save what is being typed
  // before it goes (fields save when they lose focus).
  useEffect(() => {
    const e = typeof window !== 'undefined' ? window.electron : null;
    if (!e?.uiActive) return undefined;
    let last = 0;
    const seen = () => { const now = Date.now(); if (now - last > 20000) { last = now; e.uiActive(); } };
    const kinds = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'];
    kinds.forEach((k) => window.addEventListener(k, seen, { passive: true, capture: true }));
    e.onRelease?.(() => { try { document.activeElement?.blur?.(); } catch {} });
    return () => kinds.forEach((k) => window.removeEventListener(k, seen, { capture: true }));
  }, []);

  useEffect(() => {
    const off = typeof window !== 'undefined' ? window.electron?.onNavigate?.((tab) => { if (tab === 'support') openSupport(); }) : null;
    return () => { if (typeof off === 'function') off(); };
  }, []);

  const refresh = async () => {
    if (typeof window !== 'undefined' && window.electron?.getDPIStatus) {
      try { setDpiStatus(await window.electron.getDPIStatus()); } catch {}
    }
  };

  const active = !!dpiStatus.active;
  // On, but browsers are not going through it (main.js notRouting): amber,
  // "Not working yet", never the green "Active".
  const notRouting = active && !!dpiStatus.notRouting;
  // The network itself without internet: amber, and said so (ControlPanel).
  const offline = active && !notRouting && (!!dpiStatus.offline || !!dpiStatus.portal);
  // The user's own server not carrying connections (ControlPanel).
  const ownServerDown = active && !notRouting && !!dpiStatus.ownServerDown;
  // A restart for an update that is counting down comes before any other
  // notice: its "Later" must be there to press. Otherwise an update waits
  // while the Protection panel says what is not working yet.
  const updateFirst = !!(update && update.status === 'ready' && update.restartAt);
  // The support card, and the quiet link under the main button: one at a
  // time, and neither where no way of giving works (Support.js).
  const supportCard = activeTab === 'control' && active && !notRouting && support.due && support.canPay;
  // Whether the user would like to help people in censored countries: only
  // while protection works, so the card never stands between a problem and
  // its fix (HelpBanner.js).
  const helpCard = activeTab === 'control' && active && !notRouting && !offline && !ownServerDown;

  const nav = [
    { id: 'control',  label: t('navProtection'), Icon: ShieldCheckIcon },
    { id: 'routes',   label: t('navRoutes'),     Icon: RouteIcon },
    { id: 'stats',    label: t('navStats'),      Icon: ChartIcon },
    { id: 'logs',     label: t('navLogs'),       Icon: FileTextIcon },
    { id: 'settings', label: t('navSettings'),   Icon: SlidersIcon },
    // Follow Shroudly: a tab of its own, not a card deep in About.
    { id: 'follow',   label: t('navFollow'),     Icon: UsersIcon },
    { id: 'info',     label: t('navInfo'),       Icon: InfoIcon },
  ];

  return (
    <div className="shell" data-nav={wide ? 'rail' : 'dock'} data-tab={activeTab} style={{ opacity: isLoaded ? 1 : 0 }}>
      <TitleBar />

      {/* No app header (the B design): each screen names itself on top;
          the state is on the Protection screen. */}

      <Appearance />

      <Onboarding onNavigate={setActiveTab} />

      {/* An update, a note, what a new version changed: in a box over the window. */}
      <Popups news={news} />

      {toast && <Toast message={toast.text || toast.message} note={toast.note} type={{ danger: 'error', warn: 'warning' }[toast.tone] || toast.tone || 'warning'} onClose={() => setToast(null)} />}

      {/* The pages on the right on a wide window (names under their icons,
          then the quick switches), a tab bar at the bottom on a narrow one. */}
      {/* The glass look: the map under everything, the panels glass over it. */}
      {glass && <GlassBackdrop home={dpiStatus.homeLoc} place={dpiStatus.homePlace} />}
      <div className="app-body">
        <div className="app-col">
          {/* Notices: one at a time, the first that has something to say
              (.notices). On the Protection screen they stand over its map,
              under the state (ControlPanel's NoticeSlot); elsewhere here,
              above the page. */}
          <Notices urgent={updateFirst}>
            {updateFirst && <UpdateBanner />}
            <BlockedNotice onNavigate={setActiveTab} active={active} proxyInPanel={activeTab === 'control'} />
            {!updateFirst && !(notRouting && activeTab === 'control') && <UpdateBanner />}
            <SupportBanner show={supportCard} support={support} onOpen={openSupport} />
            <HelpBanner show={helpCard} help={help} />
          </Notices>
          {activeTab !== 'control' && <NoticeSlot className="notice-page" />}

        <main
          key={activeTab}
          id="main"
          data-page={activeTab}
          className={`scroll rise min-h-0 flex-1 overflow-x-hidden ${activeTab === 'control' ? 'main-full overflow-y-auto' : 'overflow-y-auto px-4 pb-4 sm:px-6 [&>*]:mx-auto [&>*]:w-full [&>*]:max-w-[1040px]'}`}
        >
          {activeTab === 'control'  && <ControlPanel dpiStatus={dpiStatus} onStatusChange={refresh} onMessage={setToast} />}
          {activeTab === 'routes'   && <RoutesPanel dpiStatus={dpiStatus} onOpenSettings={openSettings} />}
          {activeTab === 'stats'    && <StatsPanel active={active} />}
          {activeTab === 'settings' && <SettingsPanel active={active} version={version} initialTab={settingsTab} />}
          {activeTab === 'logs'     && <LogsPanel />}
          {activeTab === 'follow'   && <div className="b-page b-page-list flex flex-col"><h1 className="b-title wrap-anywhere">{t('navFollow')}</h1><FollowSection /></div>}
          {activeTab === 'info'     && <><InfoPanel version={version} supportFocus={supportFocus} /><Footer t={t} /></>}
        </main>
        </div>

        {wide && (
          <nav className="rail no-drag" aria-label={t('navSections')}>
            {nav.map(({ id, label, Icon }) => {
              const on = activeTab === id;
              return (
                <button key={id} type="button" onClick={() => openTab(id)} data-tour={`nav-${id}`}
                        aria-current={on ? 'page' : undefined} aria-label={label} title={label} className="rail-btn">
                  <Icon className="h-5 w-5" aria-hidden />
                  <span className="rail-label" aria-hidden>{label}</span>
                </button>
              );
            })}
            <span aria-hidden className="rail-sep" />
            <QuickModes modes={dpiStatus.modes} active={dpiStatus.active} onChanged={refresh} onMessage={setToast} />
          </nav>
        )}
      </div>

      {!wide && (
        <div className="dock no-drag shrink-0 px-4 pt-1 sm:px-5"
             style={{ paddingBottom: 'calc(14px + env(safe-area-inset-bottom, 0px))' }}>
          <nav className="nav-capsule mx-auto flex w-full max-w-[600px]" aria-label={t('navSections')}>
            {nav.map(({ id, label, Icon }) => {
              const on = activeTab === id;
              return (
                <button key={id} type="button" onClick={() => openTab(id)} data-tour={`nav-${id}`}
                        aria-current={on ? 'page' : undefined} title={label} aria-label={label}
                        className="nav-btn flex min-w-0 flex-1 items-center justify-center px-1">
                  {/* Icons only on a narrow window: the name is the tooltip and
                      what a screen reader says. */}
                  <Icon className="h-[22px] w-[22px]" aria-hidden />
                </button>
              );
            })}
          </nav>
        </div>
      )}
    </div>
  );
}

function GlassBackdrop({ home, place }) {
  let cc = home;
  if (!cc) { try { cc = localStorage.getItem('shroudly_mapLoc'); } catch {} }
  const at = place && place.cc === cc ? place : null;
  return <div className="glass-back" aria-hidden><WorldMap home={cc || null} place={at} zoom={3.4} decor /></div>;
}

/* The glass look is on (<html data-surface>, Appearance.js). */
function useGlass() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = document.documentElement;
    const read = () => setOn(el.getAttribute('data-surface') === 'glass');
    read();
    const m = new MutationObserver(read);
    m.observe(el, { attributes: true, attributeFilter: ['data-surface'] });
    return () => m.disconnect();
  }, []);
  return on;
}

/* Wide enough for the pages down the right side (the rail). */
function useRail() {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const m = window.matchMedia('(min-width: 760px)');
    const on = () => setWide(m.matches);
    on();
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);
  return wide;
}
