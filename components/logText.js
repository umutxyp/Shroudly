import { unitText } from './intl';

/*
 * The background process writes log entries in English. Known messages are
 * mapped to translation keys here (with their variable parts as params);
 * anything unrecognised (raw engine output, OS error text) is shown as-is.
 */

const EXACT = {
  'DNS server: automatic': 'logDnsServerAuto',
  'Your own server: off; sites go straight again': 'logOwnServerOff',
  'Sharing this connection: off': 'logShareOff',
  'Consoles and TVs: off': 'logHomeOff',
  'Consoles and TVs: a device is connected': 'logHomeDevice',
  'The network lets this computer out: Shroudly carries on': 'logPortalOver',
  'Helping people in censored countries: on (a Snowflake proxy for Tor)': 'logSnowflakeOn',
  'Helping people in censored countries: off': 'logSnowflakeOff',
  "Helping people in censored countries: Tor's Snowflake broker does not answer from this network": 'logSnowflakeUnreachable',
  'Sharing: a new link; the old one no longer works': 'logShareNewLink',
  'Autopilot: the network changed; services will be checked again': 'logAutoNetworkChanged',
  'Advanced mode was on when protection was stopped; turning it back on': 'logAdvancedBack',
  'Advanced mode was on when protection was stopped, but security software blocked it earlier in this session; not started by itself': 'logAdvancedNotBackSecurity',
  "Windows' WinHTTP proxy cleared": 'logWinhttpCleared',
  "Windows' WinHTTP proxy could not be cleared (no administrator's permission)": 'logWinhttpNotCleared',
  'Proxy routing updated': 'logProxyRoutingUpdated',
  'Application started': 'logAppStarted',
  "Your DNS service filters sites; Shroudly's encrypted DNS goes around it.": 'logDnsFilterService',
  'The other VPN or bypass tool is no longer running.': 'logConflictGone',
  'Discord app mode on: Discord updates through Shroudly': 'logDiscordOn',
  'Discord app mode off: Discord settings restored': 'logDiscordOff',
  'Games and apps mode on: Roblox and similar programs go through Shroudly': 'logAppsOn',
  'Games and apps mode off: settings restored': 'logAppsOff',
  'Games and apps: another proxy is already set for programs (HTTPS_PROXY), so it was left as it is': 'logAppsForeign',
  'Games and apps: a setting left by an earlier run was removed': 'logAppsLeftover',
  'Auto-started in tray': 'logAutoStartedTray',
  'System proxy from the previous session could not be restored yet': 'logProxyRecoverPending',
  'The system proxy points at Shroudly again': 'logProxyOursAgain',
  'KDE proxy settings are locked by the administrator': 'logKdeLocked',
  'System proxy settings could not be restored yet; they will be at the next start': 'logProxyRestorePending',
  'The system proxy did not change, although the administrator password was accepted': 'logProxyAdminNoChange',
  'A system proxy left by an earlier version could not be switched off': 'logProxyLegacyOffFailed',
  'Firefox goes through Shroudly now; Chrome and other Chromium browsers will after you log out and back in': 'logProxyEnvFirefoxNow',
  'Chrome and other Chromium browsers will go through Shroudly after you log out and back in; Firefox has to be set by hand': 'logProxyEnvRelogin',
  'Chrome and other Chromium browsers go through Shroudly; Firefox has to be set by hand': 'logProxyEnvChromiumNow',
  'Firefox goes through Shroudly; Chrome and other Chromium browsers could not be set on this desktop': 'logProxyEnvFirefoxOnly',
  'Browser settings for the next login removed': 'logProxyEnvRemoved',
  'The address browsers use to reach Shroudly had to change; Chrome and other Chromium browsers follow the new one after you log out and back in': 'logProxyEnvPortMoved',
  'The system DNS answered none of the test names. Programs that do not go through Shroudly cannot reach anything; check the DNS program or the network settings.': 'logDnsDead',
  'Games and apps: Roblox is connecting through Shroudly': 'logAppsRoblox',
  'Autopilot: Discord is blocked on this network; Discord app mode turned on': 'logAutoDiscordOn',
  'Autopilot: Roblox is blocked on this network; Games and apps mode turned on': 'logAutoRobloxOn',
  'Autopilot: Riot Games is blocked on this network; Games and apps mode turned on': 'logAutoRiotOn',
  'Autopilot: a Roblox installer went around Shroudly; started it again through Shroudly': 'logAutoInstaller',
  'Autopilot: a Roblox installer went around Shroudly and was stopped, but the one to start in its place could not be started': 'logAutoInstallerNotStarted',
  'Autopilot: Roblox did not get through Shroudly and was closed, but could not be opened again': 'logAutoRobloxNotOpened',
  'Firefox is set not to use the system proxy, so it does not go through Shroudly. Close Firefox and Shroudly will set it back.': 'autoFirefoxClose',
  'Firefox was set not to use the system proxy. Shroudly put it back to "Use system proxy settings".': 'autoFirefoxFixed',
  'Autopilot: Roblox Studio was opened before Shroudly could take it through; the user was asked to reopen it': 'logAutoStudio',
  'Autopilot: Roblox Studio went around Shroudly again; the user was told what works': 'logAutoStudioAgain',
  'Autopilot: Roblox still does not get through after being restarted through Shroudly': 'logAutoRobloxStuck',
  'Advanced mode was not allowed; Shroudly will not ask by itself again for two weeks': 'logAutoAdvancedDeclined',
  'The downloaded Roblox installer was not signed by Roblox, so it was deleted and not started': 'logRobloxUnsigned',
  'Update ready: it waits while Roblox or Discord goes through Shroudly, and installs once they are closed or the computer has not been used for a while': 'logUpdateWaiting',
  'No tray on this desktop: the window is minimised instead of closed': 'logNoTray',
  'Starting protection, as it was left': 'logProtectionStartingAsLeft',
  "Windows' own folders were missing from PATH or not first; Shroudly put them first for itself": 'logWinPathFixed',
  'Games and apps: none of the Flatpak programs Shroudly covers is installed, so there was nothing to point at it': 'logAppsNoFlatpak',
  'This network has no internet right now: nothing connects, not even directly; Shroudly carries on when it is back': 'logOffline',
  'The internet is back': 'logOnlineAgain',
  'The settings file was damaged; the copy kept at the last start was used': 'logSettingsRestored',
  "The settings file was damaged; Shroudly started with a new install's settings": 'logSettingsReset',
  'First start: "Start at sign-in" turned on (Settings)': 'logFirstRunAutoStart',
  'Restoring system before exit...': 'logRestoringBeforeExit',
  'Shroudly engine stopped; system restored': 'logEngineStopped',
  'Engine keeps crashing; giving up. Check logs.': 'logEngineGaveUp',
  'Recovering: restoring proxy from previous session': 'logRecovering',
  'System proxy settings restored': 'logProxyRestored',
  'System proxy from the previous session restored': 'logProxyRecoveredPrevious',
  'System proxy left by an earlier version switched off': 'logProxyLegacyOff',
  'Engine stopped responding; restarting it': 'logEngineHung',
  'Advanced mode enabled': 'logAdvancedEnabled',
  'Advanced mode stopped': 'logAdvancedStopped',
  'Advanced backend exited': 'logAdvancedBackendExited',
  'Advanced mode: asking for administrator permission': 'logAdvancedAskingAdmin',
  'Advanced backend did not confirm stop; it exits on its own when Shroudly quits': 'logAdvancedNoStopConfirm',
  'Advanced mode also drops injected resets and measures the decoy TTL': 'logAdvancedProtections',
  'Advanced mode also answers the DNS of programs that ignore the proxy with encrypted DNS': 'logAdvancedDnsGate',
  'Administrator password not given; the system proxy was not changed': 'logProxyAdminCancelled',
  'Administrator password not given; the proxy settings were not put back': 'logProxyRestoreDeclined',
  'Proxy watchdog not started': 'logProxyWatchdogFailed',
  'Firefox goes through Shroudly; this session does not read the setting Shroudly writes for Chrome and other Chromium browsers, so they have to be set by hand': 'logProxyEnvNotTakenFirefox',
  'Shroudly engine stopped': 'logEngineStoppedOnly',
  'Store apps: permission was not given; Shroudly will not ask by itself again for two weeks': 'logStoreAppsDeclined',
  'Store apps: the exemptions Shroudly added could not be taken out': 'logStoreAppsRemoveFailed',
  'Store apps: the permission prompt was not answered; Shroudly will ask again next time': 'logStoreAppsNoAnswer',
  // Since 2.6.3 the explanation names no country (the older line below
  // still maps to it).
  'DNS on this network answers blocked sites with a known block page.': 'logRegion',
  'Ad blocking: fetching the list': 'logAdblockFetching',
};

/* What another program put in place of Shroudly's system proxy setting
 * (system-proxy.js, describeTakeover), translated inside the line that
 * carries it; ", probably <program>" when the program could be told. */
const PROXY_TO = [
  [/^no proxy \(removed\)$/, 'logProxyToNone', []],
  [/^a PAC on this computer at port (\d+)$/, 'logProxyToLocalPac', ['port']],
  [/^a PAC on another computer$/, 'logProxyToPacOther', []],
  [/^a PAC file on this computer$/, 'logProxyToPacFile', []],
  [/^a PAC found on the network$/, 'logProxyToWpad', []],
  [/^a manual proxy on this computer at port (\d+)$/, 'logProxyToLocalManual', ['port']],
  [/^a manual proxy on this computer$/, 'logProxyToLocalManualAny', []],
  [/^a manual proxy on another computer$/, 'logProxyToRemoteManual', []],
  [/^a manual proxy$/, 'logProxyToManual', []],
  [/^the proxy from the environment variables$/, 'logProxyToEnv', []],
];

function proxyTo(value, t) {
  const m = /^(.+?)(?:, probably (.+))?$/.exec(String(value));
  if (!m) return value;
  const to = translateWith(PROXY_TO, m[1], t) ?? m[1];
  return m[2] ? t('logProxyProbably', { to, program: m[2] }) : to;
}

const PATTERNS = [
  // The autopilot's checks, and why it does not turn Advanced mode on by
  // itself (one line per reason, autopilot.js _notAsked).
  [/^Autopilot: (\S+) could not be checked \((.+)\); tried again later$/, 'logAutoUncheckable', ['host', 'detail']],
  [/^Autopilot: (\S+) is blocked on this network \((.+)\)$/, 'logAutoBlockedOn', ['service', 'detail']],
  [/^Advanced mode was on when protection was stopped, but a game's anti-cheat is running \((.+)\); not started by itself$/, 'logAdvancedNotBackAntiCheat', ['program']],
  [/^Auto-start: (.+)$/, 'logAutoStartFailed', ['detail']],
  [/^Autopilot: (\S+) works without Shroudly on this network \((.+)\)$/, 'logAutoWorksDirect', ['host', 'detail']],
  [/^Autopilot: (.+?) needs Advanced mode on this network(?: \(.+?\))?; it was turned off by hand on (.+?), so it is not turned on by itself; turn it on in Settings$/, 'logAutoNeedsAdvOff', ['what', 'date']],
  [/^Autopilot: (.+?) needs Advanced mode on this network(?: \(.+?\))?; it was not allowed on (.+?), so it is not asked for by itself; turn it on in Settings$/, 'logAutoNeedsAdvDeclined', ['what', 'date']],
  [/^Autopilot: (.+?) needs Advanced mode on this network(?: \(.+?\))?; Shroudly does not ask for permission by itself \(a setting\); turn it on in Settings$/, 'logAutoNeedsAdvNoAsk', ['what']],
  [/^Autopilot: (.+?) needs Advanced mode on this network(?: \(.+?\))?; it could not be started earlier in this session; turn it on in Settings$/, 'logAutoNeedsAdvFailed', ['what']],
  [/^(\S+): could not be reached \(DNS\)$/, 'logUnreachableDns', ['host']],
  [/^(\S+): could not be reached \(connection\)$/, 'logUnreachableConn', ['host']],
  // A rival tool, alone and with a service whose servers do not answer.
  [/^(\S+): its servers do not answer, and (.+) is running: it changes the same connections Advanced mode does, and two of them undo each other\. Turn one of them off\.$/, 'logServiceRival', ['app', 'rival']],
  [/^(.+) is running: it changes the same connections Advanced mode does, and two of them undo each other\. Turn one of them off\.$/, 'logRivalRunning', ['rival']],
  // Games and apps (Flatpak programs), Discord app mode, the window.
  [/^Games and apps: (\S+) already has a proxy of its own, left as it is$/, 'logFlatpakOwnProxy', ['app']],
  [/^Games and apps: (\S+) could not be pointed at Shroudly$/, 'logFlatpakNotPointed', ['app']],
  [/^Games and apps: (\S+) still has Shroudly's proxy set; run: (.+)$/, 'logFlatpakStillSet', ['app', 'cmd']],
  [/^Games and apps: the local proxy could not start \((.+)\)$/, 'logAppsProxyFailed', ['detail']],
  [/^Games and apps mode on: (.+) go through Shroudly$/, 'logAppsOnList', ['apps']],
  [/^Discord app: the relay could not start \((.+)\)$/, 'logDiscordRelayFailed', ['detail']],
  [/^Window process ended \((.+)\); reopening$/, 'logWindowReopen', ['reason']],
  [/^Could not move Shroudly to Applications: (.+)$/, 'logMoveAppsFailed', ['detail']],
  // A DNS server of the user's own (issue #34).
  [/^Your DNS server is answering: (.+)$/, 'logCustomDnsRoutes', ['routes']],
  [/^Your DNS server (\S+) does not answer \((.+)\); Shroudly's built-in encrypted DNS answers until it does$/, 'logCustomDnsDown', ['server', 'reason']],
  [/^Your DNS server (\S+) does not answer \((.+)\); it is the only one used, so lookups fail until it answers$/, 'logCustomDnsDownStrict', ['server', 'reason']],
  [/^Your DNS server (\S+) answers again$/, 'logCustomDnsBack', ['server']],
  [/^(\S+): the addresses encrypted DNS gives get nowhere here; trying the one this network's DNS gives \((\S+)\)$/, 'logNetDnsTry', ['host', 'addr']],
  [/^(\S+): opened at the address this network's DNS gives \((\S+)\)$/, 'logNetDnsOk', ['host', 'addr']],
  [/^(\S+): the address this network's DNS gives \((\S+)\) gets nowhere either$/, 'logNetDnsBad', ['host', 'addr']],
  [/^UDP: (\d+) flows at once, the most the engine takes; a new one \(a game, a call, an app's QUIC\) was refused until others end$/, 'logUdpFull', ['max']],
  [/^(\S+): this network's DNS gives the same addresses \((\S*)\); they get nowhere here$/, 'logNetDnsSame', ['host', 'addr']],
  [/^DNS server: (\S+)$/, 'logDnsServerSet', ['server']],
  [/^DNS server: (\S+) \(only this one\)$/, 'logDnsServerSetStrict', ['server']],
  [/^DNS server proxy: (\S+)$/, 'logDnsServerProxy', ['proxy']],
  // A proxy on this computer where nothing runs (a program that has gone).
  [/^Games and apps: (.+) pointed at (.+), where nothing is running; Shroudly's is used while the mode is on, and the old one comes back when it goes off$/, 'logAppsDeadProxy', ['names', 'addrs']],
  [/^Autopilot: Discord Drover sent (.+) to (\S+), where nothing is running; its files \((.+)\) were moved to (.+) and it was restarted$/, 'logDroverMoved', ['app', 'addr', 'files', 'backup']],
  [/^Autopilot: Discord Drover \((.+)\) sends (.+) to (\S+), where nothing is running; its files could not be moved \((.+)\)$/, 'logDroverStuck', ['file', 'app', 'addr', 'why']],
  [/^Autopilot: (.+) sends every connection to a proxy at (\S+), where nothing is running; it cannot connect until that proxy runs again or its setting is removed$/, 'logAppProxyDead', ['app', 'addr']],
  [/^Windows' WinHTTP proxy points at (.+), where nothing is running: Windows Update, the Microsoft Store and some programs cannot connect$/, 'logWinhttpDead', ['addr']],
  [/^Ad blocking: a list of (\d+) names in use$/, 'logAdblockInUse', ['count']],
  [/^Ad blocking: the list could not be used \((.+)\)$/, 'logAdblockUnusable', ['why']],
  [/^Ad blocking: the list could not be fetched \((.+)\); Shroudly tries again later$/, 'logAdblockFetchFailed', ['why']],
  [/^Ad blocking: the list fetched is not one to use \((.+)\)$/, 'logAdblockRejected', ['why']],
  [/^Autopilot: this network forges DNS answers \((.*)\); Games and apps mode turned on, so programs that do not use the system proxy go through Shroudly too$/, 'logForgedDnsAppsOn', ['names']],
  [/^Autopilot: this network forges DNS answers \((.*)\), so programs that do not use the system proxy go around Shroudly; Games and apps mode was turned off by hand on (.+); turn it on in Settings for them$/, 'logForgedDnsAppsOff', ['names', 'date']],
  [/^Autopilot: this network forges DNS answers \((.*)\), but Games and apps mode could not be turned on \((.+)\); turn it on in Settings to try again$/, 'logForgedDnsAppsFailed', ['names', 'why']],
  // An app's own connections (not TLS or HTTP) that cannot get through (raw-apps.js).
  [/^(.+?) cannot reach its servers \((.+?)\): the network blocks those addresses themselves;/, 'logRawUnreachable', ['app', 'addrs']],
  [/^(.+?): the network stops its connections \((.+?)\) and no technique got through;/, 'logRawBlocked', ['app', 'addrs']],
  [/^(\S+): could not be reached \(not a web connection\)$/, 'logRawUnreachableAddr', ['addr']],
  [/^(\S+): still blocked after (\d+) techniques \(not a web connection\)$/, 'logRawStillBlockedAddr', ['addr', 'tries']],
  [/^([A-Za-z0-9.:_-]+): could not be reached \(DNS\)$/, 'logUnreachableDns', ['host']],
  [/^([A-Za-z0-9.:_-]+): could not be reached \(connection\)$/, 'logUnreachableConnect', ['host']],
  // Issue #29: what it was changed to, and by which program when that can
  // be told. Before the older, shorter lines, which they would also match.
  [/^Another program changed the system proxy \((.+?)\) to (.+): that traffic no longer goes through Shroudly$/, 'logProxyReplacedTo', ['what', 'to'], { to: proxyTo }],
  [/^Autopilot: another program changed the system proxy \((.+?)\) to (.+); set it back to Shroudly$/, 'logProxyRetakenTo', ['what', 'to'], { to: proxyTo }],
  [/^Another program changed the system proxy \((.+?)\)/, 'logProxyReplaced', ['what']],
  [/^Autopilot: another program changed the system proxy \((.+?)\); set it back to Shroudly$/, 'logProxyRetaken', ['what']],
  [/^Another program keeps changing the system proxy \((.+?)\), probably (.+?); Shroudly stopped setting it back/, 'logProxyFightNamed', ['what', 'program']],
  [/^Another program keeps changing the system proxy \((.+?)\); Shroudly stopped setting it back/, 'logProxyFight', ['what']],
  [/^The proxy setting from before Shroudly \((.+?)\) points at a program on this computer that is no longer running; it was switched off instead of put back$/, 'logProxyOriginalGone', ['pac']],
  [/^System routed through local proxy on port (\d+) \(administrator\)$/, 'logProxyApplied', ['port']],
  [/^System DNS is a program on this computer: (.+)$/, 'logLocalDns', ['programs']],
  [/^Games and apps: the first program connected through Shroudly \((.+)\)$/, 'logAppsFirst', ['host']],
  [/^Roblox installer downloaded through Shroudly and started \((.+)\)$/, 'logRobloxInstalled', ['version']],
  [/^Roblox could not be downloaded \((.+)\)$/, 'logRobloxDownloadFailed', ['detail']],
  [/^Roblox Studio installer downloaded through Shroudly and started \((.+)\)$/, 'logStudioInstalled', ['version']],
  [/^Roblox Studio could not be downloaded \((.+)\)$/, 'logStudioDownloadFailed', ['detail']],
  [/^Autopilot: Roblox Studio went around Shroudly again \(started by (.+)\); the user was told what works$/, 'logAutoStudioParent', ['app']],
  [/^Games and apps: links that open (.+) go through Shroudly$/, 'logAppsLinks', ['names']],
  [/^Games and apps: links could not be set to go through Shroudly \((.+)\)$/, 'logAppsLinksFailed', ['detail']],
  [/^Autopilot: (.+) did not get through Shroudly; restarted it$/, 'logAutoRestarted', ['app']],
  [/^Autopilot: a Roblox installer went around Shroudly; it was left running \((.+)\) and the user was asked to start it again$/, 'logAutoInstallerLeft', ['why']],
  [/^Autopilot: Roblox went around Shroudly; it was left running \((.+)\) and the user was asked to open it again$/, 'logAutoRobloxLeft', ['why']],
  [/^Autopilot: (.+?) needs Advanced mode(?: \(.+\))?; asking for permission$/, 'logAutoAdvancedAsk', ['host']],
  [/^Autopilot: a program reaches (\S+) directly, around Shroudly; it is not blocked on this network$/, 'logAroundClear', ['host']],
  [/^(\S+): its servers \((.+)\) do not answer on this network at all, while the internet does; the network blocks their addresses, and only a VPN gets around that$/, 'logServiceUnreachable', ['app', 'addrs']],
  [/^Autopilot: a program reaches (\S+) directly, around Shroudly; only its DNS is blocked on this network, and the program has the real address$/, 'logAroundDnsOnly', ['host']],
  // Advanced mode needed and not asked for by itself: the same words as the
  // line in the window.
  [/^Autopilot: (.+?) needs Advanced mode on this network(?: \(.*\))?; it was turned off by hand on (\S+), so it is not turned on by itself; turn it on in Settings$/, 'autoAdvancedOffBefore', ['host', 'date']],
  [/^Autopilot: (.+?) needs Advanced mode on this network(?: \(.*\))?; it was not allowed on (\S+), so it is not asked for by itself; turn it on in Settings$/, 'autoAdvancedDeclinedBefore', ['host', 'date']],
  [/^Autopilot: (.+?) needs Advanced mode on this network(?: \(.*\))?; it could not be started earlier in this session; turn it on in Settings$/, 'autoAdvancedFailedBefore', ['host']],
  [/^Autopilot: (.+?) needs Advanced mode on this network(?: \(.*\))?; Shroudly does not ask for permission by itself \(a setting\); turn it on in Settings$/, 'autoAdvancedNoAsk', ['host']],
  [/^Autopilot: (.+?) needs Advanced mode on this network(?: \(.*\))?; this account cannot give administrator permission, so it is not asked for by itself; turn it on in Settings$/, 'autoAdvancedNoAdmin', ['host']],
  [/^Autopilot: Discord is blocked on this network, but its mode was turned off by hand on (\S+); turn it on in Settings to use its app$/, 'autoDiscordOffByHand', ['date']],
  [/^Autopilot: Discord is blocked on this network, but its mode could not be turned on \((.+)\); turn it on in Settings to try again$/, 'autoDiscordFailed', []],
  [/^Autopilot: Roblox is blocked on this network, but its mode could not be turned on \((.+)\); turn it on in Settings to try again$/, 'autoRobloxFailed', []],
  [/^Autopilot: Roblox is blocked on this network, but its mode was turned off by hand on (\S+); turn it on in Settings to use its app$/, 'autoRobloxOffByHand', ['date']],
  [/^Autopilot: Riot Games is blocked on this network, but its mode could not be turned on \((.+)\); turn it on in Settings to try again$/, 'autoRiotFailed', []],
  [/^Autopilot: Riot Games is blocked on this network, but its mode was turned off by hand on (\S+); turn it on in Settings to use its app$/, 'autoRiotOffByHand', ['date']],
  [/^Store apps: (.+) cannot go through Shroudly; the switch was turned off by hand on (\S+); turn it on in Settings to let them through$/, 'autoStoreAppsOffBefore', ['apps', 'date']],
  [/^Store apps: (.+) cannot go through Shroudly; Shroudly does not ask for permission by itself \(a setting\); turn on Microsoft Store apps in Settings to let them through$/, 'autoStoreAppsNoAsk', ['apps']],
  [/^The computer woke up or its clock changed \(\w+\); waiting times start afresh$/, 'logWake', []],
  [/^(?:Games and apps|Discord app): could not reach (\S+) \(Shroudly is restarting; try again in a moment\)$/, 'logHeldRestart', ['host']],
  [/^Autopilot: (.+) needs Advanced mode, but a game's anti-cheat is running \((.+)\); not started by itself$/, 'logAutoAdvancedAntiCheat', ['host', 'program']],
  [/^Advanced mode paused: (.+) is running, and its anti-cheat does not allow the packet driver Advanced mode uses; it comes back when the game closes$/, 'logAdvancedPausedForGame', ['program']],
  [/^Repair \(Settings\): checking Shroudly's files, forgetting learned techniques, setting the network settings again$/, 'logRepairStart', []],
  [/^Repair: the engine did not start again \((.*)\)$/, 'logRepairEngineFailed', ['error']],
  [/^Repair: Shroudly's files are missing or damaged \((.+)\); install Shroudly again over this one$/, 'logRepairMissing', ['files']],
  [/^Repair done: Shroudly's files are all there, and its network settings were set again$/, 'logRepairDone', []],
  [/^Reset all settings \(Settings\): the modes turned off, every setting back to a new install's; restarting$/, 'logResetSettings', []],
  [/^Reset: a mode could not be turned off \((.*)\)$/, 'logResetModeFailed', ['error']],
  [/^(.+) has closed; Advanced mode comes back$/, 'logAdvancedBackAfterGame', ['program']],
  [/^(.+) has closed; Advanced mode is not brought back, as Shroudly does not ask for permission by itself \(a setting\)$/, 'autoAdvancedNoAskAfterGame', ['program']],
  [/^Store apps: (\d+) cannot reach Shroudly \((.+)\); asking for permission$/, 'logStoreAppsAsk', ['count', 'apps']],
  [/^Store apps: (\d+) can now reach Shroudly$/, 'logStoreAppsOn', ['count']],
  [/^Store apps: (.+) cannot go through Shroudly; permission was not given$/, 'logStoreAppsBlocked', ['apps']],
  [/^Store apps: (.+) cannot go through Shroudly until an administrator allows it \(the Microsoft Store apps switch in Settings\)$/, 'logStoreAppsNoAdmin', ['apps']],
  [/^Store apps: they could not be let through \((.+)\)$/, 'logStoreAppsFailed', ['detail']],
  [/^Store apps: the exemptions Shroudly added were taken out \((\d+)\)$/, 'logStoreAppsRemoved', ['count']],
  [/^([A-Za-z0-9.:_-]+): the site itself refuses this connection/, 'logServiceRefused', ['host']],
  [/^([A-Za-z0-9.:_-]+): accepts the connection, then nothing comes back;/, 'logServiceStall', ['host']],
  [/^Discord app mode: (.+) added$/, 'logDiscordAdded', ['builds']],
  [/^(.+) is not going through Shroudly: a proxy or VPN setting of its own, or an extension, is in the way\. Turn it off in \1, or use another browser\.$/, 'autoBrowserAround', ['browser']],
  [/^Port (\d+) is in use by another program; Shroudly is using (\d+) instead\.$/, 'logPortMoved', ['from', 'to']],
  [/^(.+?) is installed but not connected; that does not interfere\.$/, 'logIdleVpn', ['tools']],
  [/^(\S+): connects, then the network cuts it \((\w+) after (\d+) KB\)\. (Auto mode) is off, so only (\S+) is used: turn Auto mode on in Settings to let Shroudly try its other techniques\.$/, 'logCutFixed', ['host', 'reason', 'kb', 'mode', 'strategy'], { mode: (v, t) => t('autoMode') }],
  [/^(\S+): connects, then the network cuts it \((\w+) after (\d+) KB\)\./, 'logCut', ['host', 'reason', 'kb']],
  [/^(\S+): not cut by the network after all; this computer moved to another network/, 'logCutNotMoved', ['host']],
  [/^DNS answers on this network match the filtering used in (\w+)\.$/, 'logRegion', ['country']],
  [/^Encrypted DNS answering via (.+)$/, 'logDohRoutes', ['routes']],
  [/^(\S+) could not be opened with encrypted DNS switched off\./, 'logDnsReenabledForBlock', ['host']],
  [/^(.+?) was already running when protection started\./, 'logAppsNeedRestart', ['apps']],
  [/^Encrypted DNS is not reachable on this network/, 'logDohDown', []],
  [/^([A-Za-z0-9.:_-]+): blocked here, opened with (\S+) \((\d+) tries, ([^,)]+)(?:, [\d.]+ s)?\)(?: — .*)?$/, 'logSiteBypassed', ['host', 'strategy', 'tries', 'family']],
  // Advanced mode already on: nothing to suggest (issue #29).
  [/^([A-Za-z0-9.:_-]+): still blocked after (\d+) techniques \((\S+)\) — Advanced mode is on, and Shroudly keeps trying other ways$/, 'logSiteStillBlockedAdvancedOn', ['host', 'tries', 'family']],
  [/^([A-Za-z0-9.:_-]+): still blocked after (\d+) techniques \((\S+)\)/, 'logSiteStillBlocked', ['host', 'tries', 'family']],
  [/^([A-Za-z0-9.:_-]+): no answer after (\d+) techniques \((\S+)\)/, 'logSiteNoAnswer', ['host', 'tries', 'family']],
  [/^([A-Za-z0-9.:_-]+): opened a moment ago, now no answer after (\d+) techniques \((\S+)\) — the site is up, so the network is stopping it; Advanced mode is on, and Shroudly keeps trying other ways$/, 'logSiteSilentAfterOpenAdvancedOn', ['host', 'tries', 'family']],
  [/^([A-Za-z0-9.:_-]+): opened a moment ago, now no answer after (\d+) techniques \((\S+)\)/, 'logSiteSilentAfterOpen', ['host', 'tries', 'family']],
  [/^([A-Za-z0-9.:_-]+): the server refused the connection itself \(a TLS alert to the unchanged request\); not a block$/, 'logSiteServerRefused', ['host']],
  [/^([A-Za-z0-9.:_-]+): does not answer, while the rest of the site works through Shroudly; not a block$/, 'logSiteOthersWork', ['host']],
  [/^Techniques remembered for (\d+) sites restored$/, 'logTechniquesRestored', ['count']],
  [/^([A-Za-z0-9.:_-]+): connection dropped while sending \((\S+)\)$/, 'logSiteDropped', ['host', 'family']],
  [/^System: (.+?) — network (.+?), DNS (.+)$/, 'logEnvironment', ['os', 'network', 'dns']],
  [/^Also running: (.+?)\. Another bypass tool/, 'logConflict', ['tools']],
  [/^Your DNS is being tampered with \((.+?)\)\./, 'logDnsForgedFixed', ['hosts']],
  [/^Your provider's DNS returns forged answers for (.+?);/, 'logDnsForgedHandled', ['hosts']],
  [/^Shroudly engine active \(strategy: (.+)\)$/, 'logEngineActive', ['strategy']],
  [/^Engine listening on (\S+)$/, 'logEngineListening', ['address']],
  [/^Starting engine: (.+)$/, 'logEngineStarting', ['detail']],
  [/^Engine exited unexpectedly \(code (.+?)\)\.?$/, 'logEngineCrashed', ['code']],
  [/^Restarting engine in (\d+)\s*ms \(attempt (\d+)\/(\d+)\)$/, 'logEngineRestarting', ['delay', 'attempt', 'max']],
  [/^Auto: (\S+) is not blocked here$/, 'logProbeNotBlocked', ['host']],
  [/^Auto: (\S+) works with (.+)$/, 'logProbeWorks', ['host', 'strategy']],
  [/^Auto: (\S+) stays blocked\b/, 'logProbeBlocked', ['host']],
  [/^System routed through local proxy on port (\d+)$/, 'logProxyApplied', ['port']],
  [/^Could not set system proxy: (.+)$/, 'logProxyFailed', ['detail']],
  [/^Proxy restore issue: (.+)$/, 'logProxyRestoreIssue', ['detail']],
  [/^Logs could not be saved: (.+)$/, 'logLogsSaveFailed', ['detail']],
  [/^Start failed: (.+)$/, 'logStartFailed', ['detail']],
  [/^Protection is meant to be on but is not running: starting it again \(try (\d+)\)$/, 'logProtectionAgain', ['n']],
  [/^Settings cannot be saved \((.+)\); changes last until Shroudly closes$/, 'logSettingsUnsaved', ['detail']],
  [/^Unexpected error, Shroudly keeps running: (.+)$/, 'logUnexpected', ['detail']],
  [/^Recovery at start failed: (.+)$/, 'logRecoveryFailed', ['detail']],
  [/^This network sends everything through its own proxy \((.+)\), which Shroudly cannot pass traffic on to; Stop puts it back$/, 'logOwnProxy', ['what']],
  [/^macOS: Shroudly's setting put on (.+), a network connection added since Start$/, 'logMacServiceAdopted', ['names']],
  [/^Stop failed: (.+)$/, 'logStopFailed', ['detail']],
  [/^Advanced mode failed: (.+)$/, 'logAdvancedFailed', ['detail']],
  [/^Advanced backend active \(fake TTL (\d+)\)$/, 'logAdvancedBackendActive', ['ttl']],
  [/^Start at login is turned off in Windows; Shroudly leaves it off$/, 'logAutoStartOffInWindows', []],
  [/^Update available: version (\S+)$/, 'logUpdateAvailable', ['version']],
  [/^Update downloaded: version (\S+)$/, 'logUpdateDownloaded', ['version']],
  [/^Update failed: (.+)$/, 'logUpdateFailed', ['detail']],
  [/^Installing update (\S+)$/, 'logUpdateInstalling', ['version']],
  [/^Update (\S+) could not be installed \((.+)\); Shroudly carries on with version (\S+)$/, 'logUpdateInstallFailed', ['version', 'detail', 'current']],
  [/^Update (\S+) needs (\d+) MB of free disk space; Shroudly tries again at the next check$/, 'logUpdateNoSpace', ['version', 'size']],
  [/^The downloaded update (\S+) is missing or damaged; downloading it again$/, 'logUpdateRedownload', ['version']],
  [/^Update (\S+): Shroudly cannot replace itself in (.+); download it from the download page$/, 'logUpdateManualFolder', ['version', 'folder']],
  [/^Update (\S+) is not downloaded by itself on a metered connection$/, 'logUpdateMetered', ['version']],
  [/^Update (\S+): this is the 32-bit Shroudly on a 64-bit Windows, so the 64-bit one is installed \(Advanced mode works there; settings stay\)$/, 'logUpdateTo64', ['version']],
  [/^Shroudly could not be moved to the Applications folder \((.+)\)$/, 'logUpdateMoveFailed', ['detail']],
  [/^Settings applied \(strategy: (.+)\)$/, 'logSettingsApplied', ['strategy']],
  [/^Site list updated: (\d+) sites \((\d+) added, (-?\d+) removed\)$/, 'logSiteListUpdated', ['count', 'added', 'removed']],
  [/^Site list: the downloaded list was refused \((.+)\)$/, 'logSiteListRefused', ['detail']],
  [/^Site list: could not check for a newer list \((.+)\)$/, 'logSiteListUnreachable', ['detail']],
  [/^Could not change the system proxy as administrator: (.+)$/, 'logProxyAdminFailed', ['detail']],
  [/^KDE proxy setting failed: (.+)$/, 'logKdeProxyFailed', ['detail']],
  [/^gsettings failed: (.+)$/, 'logGsettingsFailed', ['detail']],
  [/^Restart failed: (.+)$/, 'logRestartFailed', ['detail']],
  [/^Could not save proxy state: (.+)$/, 'logProxyStateSaveFailed', ['detail']],
  [/^Could not install proxy restore hook: (.+)$/, 'logProxyHookFailed', ['detail']],
  [/^Could not write (.+?) for the next login: (.+)$/, 'logEnvWriteFailed', ['file', 'detail']],
  [/^Could not update proxy routing: (.+)$/, 'logProxyRoutingFailed', ['detail']],
  [/^Encrypted DNS unavailable: (.+)$/, 'logDohUnavailable', ['detail']],
  [/^engine error: (.+)$/, 'logEngineError', ['detail']],
  // The system proxy not set, why, and the address apps can still be given.
  [/^This macOS account may not change the network settings without an administrator's password\. Apps can still use SOCKS5 (\S+) directly \(PAC: (\S+)\)\.$/, 'logProxyManualNeedsAdmin', ['socks', 'pac']],
  [/^The desktop proxy setting could not be read\. Apps can still use SOCKS5 (\S+) directly \(PAC: (\S+)\)\.$/, 'logProxyManualUnreadable', ['socks', 'pac']],
  [/^The desktop refused the proxy setting\. Apps can still use SOCKS5 (\S+) directly \(PAC: (\S+)\)\.$/, 'logProxyManualRefused', ['socks', 'pac']],
  [/^This desktop has no system proxy setting\. Apps can still use SOCKS5 (\S+) directly \(PAC: (\S+)\)\.$/, 'logProxyManualNoSystem', ['socks', 'pac']],
  [/^This session does not read the setting Shroudly writes for Chrome and other Chromium browsers\. Apps can still use SOCKS5 (\S+) directly \(PAC: (\S+)\)\.$/, 'logProxyManualNotTaken', ['socks', 'pac']],
  [/^The administrator of this computer set the proxy for all its users \(Group Policy\), so browsers do not follow Shroudly's; Advanced mode works beneath it\. Apps can still use SOCKS5 (\S+) directly \(PAC: (\S+)\)\.$/, 'logProxyManualPolicy', ['socks', 'pac']],
  [/^Windows did not let Shroudly set the system proxy \((.+?)\)\. Apps can still use SOCKS5 (\S+) directly \(PAC: (\S+)\)\.$/, 'logProxyWinRefused', ['reason', 'socks', 'pac']],
  [/^Your own server: (.+); every site goes through it$/, 'logOwnServerOn', ['server']],
  [/^Sharing this connection: on \(port (\d+)\)$/, 'logShareOn', ['port']],
  [/^Consoles and TVs: on, at (\S+)$/, 'logHomeOn', ['address']],
  [/^Consoles and TVs: this computer's address is now (\S+) \(it was (\S+)\); the devices' DNS has to be set to it$/, 'logHomeMoved', ['address', 'was']],
  [/^This network waits for a sign-in \(.*\): Shroudly steps aside for its page and carries on by itself once it lets this computer out$/, 'logPortal', []],
  [/^Helping people in censored countries: someone reached Tor through this computer \((\d+) since it was turned on\)$/, 'logSnowflakeHelped', ['total']],
  [/^Helping people in censored countries could not start: (.+)$/, 'logSnowflakeFailed', ['error']],
  [/^Sharing: the router forwards port (\d+) \(internet address (\S+)\)$/, 'logShareUpnp', ['port', 'address']],
  [/^Sharing: the router forwards port (\d+), but its address \((.+?)\) is not on the internet; people on this network can use it$/, 'logShareUpnpPrivate', ['port', 'address']],
  [/^Sharing: no way in from the internet \((.+)\); people on this network can use it$/, 'logShareNoUpnp', ['why']],
  [/^Your own server \((.+?)\) could not be used: (.+)$/, 'logOwnServerDown', ['server', 'why']],
  [/^Only this country's own network answers: the connection to the rest of the world is cut \((\S+) opens, the world's addresses do not\)\. No app can get past that; Shroudly carries on when it is back$/, 'logNationalOnly', ['host']],
  [/^Windows does not let Shroudly start reg\.exe \((\S+)\); Shroudly reads and writes these settings itself$/, 'logRegExeRefused', ['code']],
  [/^The system proxy was not set\. Apps can still use SOCKS5 (\S+) directly \(PAC: (\S+)\)\.$/, 'logProxyManualNotSet', ['socks', 'pac']],
];

/* The first of `table` that matches `msg`, translated; undefined when none
 * does. An entry may name params that are themselves translated (sub). */
function translateWith(table, msg, t) {
  for (const [re, key, names, sub] of table) {
    const m = msg.match(re);
    if (m) {
      const params = {};
      names.forEach((n, i) => { params[n] = m[i + 1]; });
      for (const [n, fn] of Object.entries(sub || {})) params[n] = fn(params[n], t);
      return t(key, params);
    }
  }
  return undefined;
}

export function localizeLog(message, t) {
  if (typeof message !== 'string') return String(message ?? '');
  const msg = message.trim();
  if (EXACT[msg]) return t(EXACT[msg]);
  const out = translateWith(PATTERNS, msg, t);
  return out === undefined ? message : out;
}

const OPENED = /^([A-Za-z0-9.:_-]+): blocked here, opened with (\S+) \((\d+) tries, [^,)]+(?:, ([\d.]+) s)?\)/;

/* One log line as the Logs screen shows it (the B design): a short title in
 * bold and, under it, the rest. A blocked site opened reads "x.com opened"
 * over "technique · 3 tries · 9.9 s"; any other line is cut where it says
 * "what: details" or "this; that", when the first part is short enough to
 * be a title. */
export function logEntry(message, t, language) {
  const raw = typeof message === 'string' ? message.trim() : String(message ?? '');
  const m = raw.match(OPENED);
  if (m) {
    const parts = [m[2], t('logsTries', { count: Number(m[3]) })];
    if (m[4]) {
      let sec = `${m[4]} s`;
      try { sec = unitText(Number(m[4]), 'second', language, { maximumFractionDigits: 1 }).replace(/\.$/, ''); } catch {}
      parts.push(sec);
    }
    return { title: t('lastOpenedTitle', { host: m[1] }), sub: parts.join(' · '), opened: true };
  }
  const text = localizeLog(raw, t);
  for (const sep of ['; ', '؛ ', ': ', '：']) {
    const i = text.indexOf(sep);
    if (i > 2 && i <= 48 && text.length - i - sep.length >= 6) {
      return { title: text.slice(0, i), sub: text.slice(i + sep.length), opened: false };
    }
  }
  return { title: text, sub: '', opened: false };
}
