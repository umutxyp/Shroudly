<div align="center">
  <img src="public/logo.png" alt="Shroudly Logo" width="160"/>

  # Shroudly

  **Unseen. Unstoppable.**

  [![Release](https://img.shields.io/github/v/release/umutxyp/Shroudly)](https://github.com/umutxyp/Shroudly/releases/latest)
  [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
  [![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white)](https://tauri.app/)
  [![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=next.js)](https://nextjs.org/)
  [![Windows](https://img.shields.io/badge/Windows-0078D6?logo=windows)](#)
  [![macOS](https://img.shields.io/badge/macOS-000000?logo=apple)](#)
  [![Linux](https://img.shields.io/badge/Linux-FCC624?logo=linux&logoColor=black)](#)
  [![Android](https://img.shields.io/badge/Android-3DDC84?logo=android&logoColor=white)](#android)
  [![Android TV](https://img.shields.io/badge/Android%20TV-3DDC84?logo=android&logoColor=white)](#android-tv-and-google-tv)
  [![Google Play](https://img.shields.io/badge/Google%20Play-Get%20it-414141?logo=googleplay&logoColor=white)](https://play.google.com/store/apps/details?id=me.codeshare.shroudly)
  [![App Store](https://img.shields.io/badge/App%20Store-iPhone%20%C2%B7%20iPad%20%C2%B7%20Mac-0D96F6?logo=appstore&logoColor=white)](https://apps.apple.com/app/id6830329471)
  [![iOS](https://img.shields.io/badge/iPhone%20%26%20iPad-000000?logo=apple)](#iphone-ipad-mac-and-apple-tv)
  [![Apple TV](https://img.shields.io/badge/Apple%20TV-000000?logo=apple)](#iphone-ipad-mac-and-apple-tv)
  [![Donate](https://img.shields.io/badge/Donate-PayPal-00457C?logo=paypal&logoColor=white)](https://www.paypal.com/donate?campaign_id=BV7WTVT9VJQQ6)

  > Open blocked websites and apps — **YouTube, Instagram, X (Twitter), Facebook, WhatsApp, Telegram, Discord, Reddit, Wikipedia, Twitch, Roblox, League of Legends, news sites** and more — on **Windows, macOS, Linux, Android, Android TV, iPhone, iPad and Apple TV**. No VPN server, no account, no drivers by default, and nothing that permanently changes your network settings.

  **A [Codeshare](https://codeshare.me) product**

  <br/>

  <img src="https://raw.githubusercontent.com/wiki/umutxyp/Shroudly/images/app-en.webp" alt="Shroudly on a computer: the map with where Shroudly is open right now, the sites it opened, and the menu" width="820"/>

  <a href="https://youtu.be/MP0l_vBUirE">
    <img src="https://img.youtube.com/vi/MP0l_vBUirE/maxresdefault.jpg" alt="Shroudly: unblock Discord, YouTube and Telegram without a VPN (video)" width="720"/>
  </a>

  ▶ **[Watch the video: unblock Discord, YouTube and Telegram without a VPN (6 min)](https://youtu.be/MP0l_vBUirE)**

  ★ **[Follow Shroudly](#follow-shroudly)**: [Instagram](https://instagram.com/umutxyp) · [YouTube](https://youtube.com/@umutxyp) · [TikTok](https://tiktok.com/@umutxyp) · [X](https://x.com/devbayraktar) · [Discord](https://discord.gg/BhdgVfsFVC)

  ♥ **[Support Shroudly](#support-shroudly)**: PayPal
</div>

---

## What it opens

Shroudly is not made for one site. It gets past the filter itself, so whatever that filter blocks by name opens again: in a browser, in apps, and on Android, iPhone, iPad and TVs in every app at once.

| | Examples |
|---|---|
| **Video and streaming** | YouTube, Twitch, Vimeo, Dailymotion, SoundCloud |
| **Social networks** | Instagram, X (Twitter), Facebook, TikTok, Reddit, Pinterest, Threads, Bluesky, Tumblr, LinkedIn |
| **Messaging** | Telegram, WhatsApp, Discord (text, voice and the app's own updater), Signal's website |
| **Games** | Roblox (the app and its installer too), League of Legends, VALORANT, Steam's community and store pages |
| **Knowledge and news** | Wikipedia, Medium, Wattpad, Archive.org, BBC, Deutsche Welle, VOA, Radio Free Europe, independent and exiled media |
| **Work and tools** | GitHub, Pastebin, Google services where they are filtered, cloud storage, developer tools that ignore the system proxy |

Where it is used: on networks that filter by **name** — the site's name in the first packet (SNI or HTTP `Host`) or forged DNS answers — such as those in **Turkey, Iran, Russia, Pakistan, Egypt, Indonesia, Vietnam, Belarus, Kazakhstan, Uzbekistan, Turkmenistan, Azerbaijan, Iraq, Bangladesh, Myanmar** and many schools, offices and public Wi-Fi networks. Where a whole country is cut off or a service's server addresses themselves are blocked, Shroudly says so plainly and offers what still helps — the last way out through Tor and Snowflake, your own server, a connection shared by someone abroad ([what Shroudly cannot fix](#what-shroudly-cannot-fix), [internet shutdowns](https://github.com/umutxyp/Shroudly/wiki/Shutdowns-en)).

Shroudly does not change your address: a service that refuses your country on its own (by its own rules or sanctions, not your network's filter) still refuses it, and Shroudly tells you so instead of trying forever.

## What is Shroudly?

Shroudly runs a tiny local proxy and reshapes the **first packet** of each
connection — the one that carries the TLS SNI or the HTTP `Host` header — so that
Deep Packet Inspection (DPI) systems can no longer read which site you are
visiting. Your traffic still goes straight to the real server; only the DPI in
the middle is defeated.

It is built on its own engine, **`shroudly-core`**, written from scratch in
portable C. Its default mode uses nothing but the operating system's own socket
API, so the exact same technique works unprivileged on every platform — no
kernel driver, no WinDivert, no external library.

For networks with **stateful** DPI, which follows whole connections, there is
[Advanced mode](#advanced-mode-stateful-dpi) for Windows and Linux, which works
at the packet layer. It needs administrator rights and, on Windows, uses the
bundled WinDivert driver. It is only used when a site needs it or when you turn
it on, and the system asks for your permission first.

Names are looked up over encrypted DNS, so forged DNS answers — the most common
kind of blocking — stop working too. For the Discord app, whose own updater
ignores the system proxy, [Discord app mode](#discord-app-mode) brings that
traffic through Shroudly as well, and for Roblox, Roblox Studio and other
programs that ignore it, so does [Games and apps mode](#games-and-apps-mode-roblox).

Nobody has to know any of this. The [autopilot](#autopilot) notices what is in
the way and turns on what is needed by itself, then says what it did in one
line.

On **Android** the same engine runs inside the app, which works as a local
VPN: every app on the phone goes through Shroudly, games and voice calls
included, with nothing to turn on ([details](#android)). The same APK runs
on **Android TV and Google TV**, used with the remote
([details](#android-tv-and-google-tv)).

While Shroudly is active it points the system (or your browser) at its local
proxy, and it always restores the previous setting on stop, crash, or logout —
so your internet is never left broken.

How the system is pointed at it, on every OS and in both routing modes: a
proxy auto-config (PAC) file served on `127.0.0.1` (the first free port from
10840 to 10859), set as the system's automatic proxy configuration. Through
it every browser speaks SOCKS5 to Shroudly and leaves the name lookup to it.
This machine and the local network always connect directly; every other site
Shroudly routes goes only through it, never quietly around it. The one
exception is XFCE, LXQt and other desktops without a proxy setting: a browser
there keeps Shroudly's address from when it started, so whenever Shroudly is
not answering (stopped, quit, restarting) it connects directly instead of not
at all.

| System | Where the setting goes |
|---|---|
| Windows | The per-user automatic configuration script (no admin rights). Your own manual proxy setting is left as it is. |
| macOS | Automatic proxy configuration on every network service. An administrator account needs no password; a Standard account needs an administrator's password once per session (the setting then also stays through an engine restart), and Shroudly puts the setting back without asking again, also on logout or shutdown. Only after a restart of the Mac under it is the password asked for again, once (at login, or when Shroudly's window is next opened), never while quitting; if you dismiss it, Shroudly does not ask again by itself, and the window offers a button to put the settings back. |
| Linux, GNOME / Cinnamon / Unity / MATE | GNOME's proxy setting, in automatic mode. |
| Linux, KDE Plasma | KDE's proxy setting (`kioslaverc`), as a proxy configuration script. |
| Linux, XFCE / LXQt / window managers | These desktops have no system proxy. Firefox follows GNOME's setting wherever it is installed, so Shroudly sets that, and Firefox goes through Shroudly at once. Chrome, Edge, Brave and other Chromium browsers read the `auto_proxy` variable they were started with, so Shroudly writes it where the next login picks it up: `~/.config/environment.d/90-shroudly.conf`, LXQt's `~/.config/lxqt/session.conf` (`[Environment]`), or a marked block in `~/.xprofile` (XFCE and other X11 sessions), and into the systemd and D-Bus activation environment. After you log out and back in they go through Shroudly too; the window says which browsers are covered. A session that does not read these files (`startx`, or a Wayland compositor started from a text console) is noticed at the next login, and the window shows the address to set by hand instead. Chromium browsers and apps (VS Code, Slack, Discord) read the address when they start: one that was already open before Shroudly started may connect directly until it is reopened, and the window says so. |

On XFCE, LXQt and similar desktops these login entries stay while protection
is on, through quitting, logging out and crashes (a browser started while
Shroudly is not running finds nothing at that address and connects
directly; while Shroudly runs with protection off, the address answers
"connect directly"), and are removed exactly as they were found when you
switch protection off, or when Shroudly starts with protection off.
Uninstalling a Linux package cannot remove files in your home folder; switch
protection off before uninstalling, or delete
`~/.config/environment.d/90-shroudly.conf`, the `auto_proxy` line in
`~/.config/lxqt/session.conf` and the Shroudly block in `~/.xprofile`
yourself.

If another program (a VPN client, another proxy tool) takes the system proxy
over while Shroudly is on, Shroudly notices within a minute and says so, and
it does not undo that program's setting when it stops.

---

## How it works

```
Without Shroudly:
  [Browser] --> [DPI reads SNI "example.com" -> BLOCKED] --> X

With Shroudly:
  [Browser] --> [shroudly-core local proxy]
                     |  splits / reorders the ClientHello so the SNI is never
                     |  readable in a single segment
                     v
                [DPI sees fragments it cannot reassemble -> passes]
                     v
                [Real server reassembles normally -> OK]
```

The engine inspects the first client payload, finds the exact SNI/Host position
(parsing the whole TLS ClientHello, even when it spans several TCP segments —
which modern post-quantum Chrome hellos routinely do), and applies a **desync
strategy**:

| Technique | What it does |
|-----------|--------------|
| **TLS record split** | Re-frames the handshake as two TLS records (allowed by RFC 8446 §5.1), with the name split between them: just after its first byte, in its middle, or one byte before its end (ByeByeDPI's `-r-1+se`, which opens YouTube's video servers in Iran). Beats filters that reassemble TCP, which plain splitting cannot. |
| **Split** | Sends the ClientHello as several TCP segments so the name is cut across segment boundaries. |
| **Disorder** | The halves really arrive out of order; the server's TCP stack reorders them, a stateless filter cannot. |
| **Out-of-band byte** | One byte goes as TCP urgent data: the server drops it from the stream, a filter that ignores the urgent pointer does not. |
| **Decoy (Linux)** | A first segment the server is guaranteed to discard (TCP signature option), so only the filter reads it. No privileges needed. |
| **HTTP Host scramble** | Rewrites `Host:` casing for plain HTTP. |
| **Encrypted DNS** | DNS-over-HTTPS over [17 routes from 6 operators](#encrypted-dns-routes); answers pointing at ~180 known block pages are refused. On by default. |
| **Your own DNS server** | Optional (desktop Settings → Connection → DNS server, Android Settings → Advanced → DNS server; [#34](https://github.com/umutxyp/Shroudly/issues/34)): DNS over HTTPS, DNS over TLS, DNS over TCP (for networks that block or forge UDP port 53 but leave TCP alone) or plain DNS, by address or by name. It is asked once before it is used and the answer shown. DoH and DoT go through the engine like any site; a server's name is looked up over the built-in encrypted DNS, never the network's. If it stops answering, the built-in encrypted DNS answers until it is back, and the log says so; with **Only this server** ticked nothing else is ever asked, and lookups fail until it answers. A "server failure" (SERVFAIL) answer, which a validating resolver gives for a name whose DNSSEC signatures are wrong, is taken as the answer and never asked of anyone else. On Android DoH speaks HTTP/1.1 (as the built-in routes there), so a server that accepts only HTTP/2 answers on the desktop only. |
| **Block ads and trackers** | Optional, off by default (desktop Settings, Android Settings; not in the Google Play copy, whose policy does not allow blocking other apps' ads). Names on Shroudly's ad and tracker list get 0.0.0.0 / `::` or have their connection ended inside the engine, in every app; nothing is fetched for them. The list is combined every week from [AdGuard DNS filter](https://github.com/AdguardTeam/AdGuardSDNSFilter), [HaGeZi's Multi PRO](https://github.com/hagezi/dns-blocklists), [EasyList and EasyPrivacy](https://easylist.to) and [StevenBlack/hosts](https://github.com/StevenBlack/hosts) ([`scripts/adblock-list/build.js`](scripts/adblock-list/build.js), published as `adblock.txt` on the `site-list` branch, GPL-3.0): about 345 000 names, which cover over 99% of the domains uBlock Origin Lite's lists block, plus the trackers of phones and TVs. A week whose sources fail, or whose result would block a site everyone needs, publishes nothing. It blocks by name, as AdGuard DNS or NextDNS do: what a browser extension does inside a page (hiding empty ad boxes, ads served from the site's own name, such as YouTube's) is out of its reach. The list is downloaded through the engine, checked before use, refreshed weekly; sites can be exempted. Nothing about blocked names is logged or sent. |
| **Desktop settings** | Four tabs (2.6.48): **General** (the language, testing a site, Advanced mode, the modes for Discord, games and Microsoft Store apps), **Connection** (the technique, encrypted DNS and your own DNS server, IPv6, which sites go through Shroudly, ads and trackers), **Server and sharing** (your own server, sharing your connection, helping people in censored countries) and **Application** (starting with the computer, the tray, notifications, updates, Repair, Reset all settings, Quit, the colours). Settings opens on General. |
| **Android settings** | The last icon in the menu (the mode, the technique, the DNS server, QUIC, IPv6 and automation apps are under **Advanced**): the app's language (the phone's, or any of the 31; on Android 13+ the system's per-app language), the accent colour (the desktop's nine, or the logo's blue), the bypass technique (the desktop's list; automatic by default), apps that skip Shroudly (their traffic goes straight out, e.g. a game), or the other way round, only the apps chosen go through Shroudly ([#60](https://github.com/umutxyp/Shroudly/issues/60)); **QUIC off** (apps use TCP, which the techniques get through) and **IPv6 off** (IPv4 only, apps told at once there is no IPv6) for networks that block or slow those down ([#59](https://github.com/umutxyp/Shroudly/issues/59)); starting when the phone starts, and **automation apps** (Tasker, MacroDroid; off by default): a broadcast to `me.codeshare.shroudly` with the action `me.codeshare.shroudly.action.START`, `STOP` or `TOGGLE` turns protection on and off. The screen has a bar with its title and a way back; a setting shows its title (and its value), and what it does is explained once its section's ⓘ is tapped ([#47](https://github.com/umutxyp/Shroudly/issues/47)). |
| **Proxy only (computers)** | Settings → Connection → Routing: Shroudly runs as a proxy on `127.0.0.1:10808` (SOCKS5 and HTTP) and changes nothing on the computer: no system proxy, no mode turned on by itself. Programs set to that address go through it; the port can be changed, and Shroudly says which one it is on when another program has it. Windows (7 and 8.1 too), macOS (the download from this site) and Linux. |
| **Android proxy only** | Settings → Advanced → Mode: instead of the VPN, Shroudly runs as a proxy on `127.0.0.1:10808` (SOCKS5 and HTTP) and leaves Android's one VPN slot to another VPN app. Apps set to use it go through Shroudly (the Wi-Fi network's proxy: host `127.0.0.1`, port `10808`, or an app's own proxy setting); the rest connect as they would without it. No VPN permission is asked for. |
| **Repair, and Reset all settings** | Desktop Settings → Application tab ([#46](https://github.com/umutxyp/Shroudly/issues/46)). **Repair** checks Shroudly's own files (the engine, and Advanced mode's where the system has it; one missing or damaged is named, with the way to get it back: installing Shroudly again over itself keeps every setting), forgets the techniques it learned, starts the engine anew and sets the system proxy again, empties the system's DNS cache where that needs no password, fetches the ad and tracker list again and looks at Windows' WinHTTP proxy; your settings stay. **Reset all settings** turns the modes off the way their own switches do (Discord's settings, `HTTPS_PROXY`, the links, the Store apps' exemptions, Advanced mode), puts every setting back to a new install's (the language stays) and restarts the app. ([`electron/repair.js`](electron/repair.js)) |
| **Programs that ignore the system proxy** | On a network that forges DNS answers, the autopilot turns on Games and apps mode by itself (Windows, macOS): new programs get `HTTPS_PROXY` (and `NODE_USE_ENV_PROXY=1` for Node.js) pointing at Shroudly, so command-line tools, bots and games that never read the system proxy go through it too; restart the ones already open. Only Shroudly's own values are ever removed. |
| **Off (encrypted DNS only)** | The last choice among the bypass strategies (desktop and Android): every connection goes out exactly as the app sent it, and only name lookups go through the encrypted DNS (or your own server). For networks where DNS is the only block, or to tell whether a technique is in the way. |
| **Auto-probe** | Opens each blocked site with a real handshake, trying combinations of the above, and remembers the one that works per site. If a site connects and is then cut, the next connection tries the next technique. |

> **Note on fake packets.** Low-TTL decoys like those used by driver-based tools
> need raw packet injection, which a userspace proxy cannot do without
> corrupting the real stream. They live in the separate, privileged
> [Advanced mode](#advanced-mode-stateful-dpi). The default mode's techniques
> are enough for filters that read the first packet (Turkey, for one).

---

## Android

The Android app runs the same engine as the desktop, with the same automatic
techniques, remembered techniques and encrypted DNS. Android lets an app see
other apps' connections only as a VPN, so Shroudly is one there: nothing leaves
the phone through a server of ours, the "VPN" is local and only reshapes the
phone's own connections.

- Every app goes through it: browsers, Discord, Roblox and other games, with
  no separate Discord or Games and apps mode needed.
- A Quick Settings tile turns it on and off (Settings → Quick Settings tile
  puts it in the panel; on Android 13 and later with one tap). On when the
  phone restarted or Shroudly was updated, it comes back on by itself.
- Connections that stay quiet for a long time are kept open: a chat app
  waiting for the next message (Instagram, WhatsApp, Telegram) and push
  notifications keep their connection for up to an hour of silence, where
  the tunnel used to end it after five minutes and messages then went late.
- It stays on until you turn it off. Some phones end apps while the screen is
  locked (a power saver that also turns Wi-Fi and mobile data off): Shroudly
  then comes back by itself as soon as a network is there again, with no tap
  needed ([#39](https://github.com/umutxyp/Shroudly/issues/39)). The same
  happens after protection ended on its own (at most three times an hour).
  While there is no network at all, it does no checks that would wake the
  phone for nothing.
- The APK from Releases looks for updates on GitHub and says a new version
  once in a notification; **Download and install** fetches it, checks that it
  is signed with the same key, and Android asks you to confirm. A copy that
  Google Play installs or updates (same package and signing key, so either
  one updates the other) is updated by Play and does not ask GitHub.
- Advanced mode is not available (Android would need root for it).
- Android allows one VPN at a time, so another VPN app and Shroudly cannot be
  on together.
- It is counted in the live user count exactly like the desktop app: the same
  request, only while protection is on, through the engine, and it can be
  switched off in Settings ([Privacy](#privacy)).
- Devices on the phone's hotspot are not covered: Android never sends
  tethered traffic through a VPN, and Proxy only listens on the phone
  itself. A computer on the hotspot needs Shroudly of its own (the desktop
  app).
- A **home-screen widget** shows whether protection is on and switches it
  with a tap (from 2.6.52).
- **Help through this device** (Settings, off until you turn it on, from
  2.6.52): Shroudly itself runs a Snowflake proxy for the Tor network, the
  computer's own, while protection is on and the phone is charging on Wi-Fi,
  so it costs no battery and no mobile data.

Building and testing it: [android/README.md](android/README.md).

### Android TV and Google TV

The same APK runs on Android TV and Google TV (Android 8 or newer, from
2.6.50) and covers every app on the TV: YouTube, browsers, streaming apps.

1. Put the APK ([download](https://shroudly.codeshare.me/dl/android)) on the
   TV with a file manager app or "Send files to TV", open it there and allow
   the install.
2. Open Shroudly from the TV's row of apps. The remote's arrows move a ring
   in the accent colour between the controls; OK on **Start** turns
   protection on.
3. The TV asks once to allow the VPN: press down, then move to **OK**.

Everything else is as on a phone. The Quick Settings tile row is left out,
since a TV has no such panel.

## iPhone, iPad, Mac and Apple TV

The same engine and encrypted DNS as the desktop and Android, as a VPN on the
device (a packet tunnel): iPhone and iPad on iOS 16 or newer, the Mac from
the same build (macOS 13 or newer), and Apple TV on tvOS 17 or newer. On the
**[App Store](https://apps.apple.com/app/id6830329471)** for iPhone, iPad and Mac (one listing; the App Store
keeps it updated; not in China, and taken off the Russian App Store on
Roskomnadzor's demand). Apple TV is on TestFlight only. Each release also carries
`Shroudly-…-iOS.ipa` for TrollStore, for devices without the App Store.

- **The `.ipa`** is signed ad hoc with its entitlements (the VPN extension,
  its app group), so it installs two ways:
  - with **TrollStore**, which keeps them, on the iOS versions TrollStore
    supports (16.0 to 16.6.1, 16.7 RC and 17.0);
  - signed with a **paid** Apple developer account that has the Network
    Extension capability (the bundle IDs and the app group changed to the
    account's).

  Signing it with a **free** Apple ID (AltStore, SideStore, Sideloadly, ESign
  and the like) removes the VPN permission: iOS then never shows its *Add VPN
  Configurations* question, and the app cannot start. Since 2.6.48 such a copy
  says so on its main screen, with a link here
  ([#65](https://github.com/umutxyp/Shroudly/issues/65)).
- **Main screen:** the map with your place on it, live stats (sites opened,
  how long it has been on, data moved) and Start; on iPad and Mac the site
  list and the menu stand beside the map.
- **Settings:** the technique, the accent colour, QUIC and IPv6 off, keeping
  protection on, *Count me in the live total*, **Block ads and trackers**
  with exceptions (a compact list, the AdGuard DNS filter and StevenBlack's
  hosts, so the VPN stays inside the memory iOS allows), a **DNS server** of
  your own (DoH, DoT, TCP, UDP; *Only this server*), and **Your own server**
  (`socks5://`, `http://`, Shadowsocks `ss://`, `vless://` or `trojan://`; the link's password is not
  shown). If your server stops working, the main screen says so and why;
  while it works, it shows the address sites see.
- **Widgets** for the Home Screen, the Lock Screen and the Mac desktop, a
  **Control Center** switch on iOS 18, and **Shortcuts / Siri** to start and
  stop protection.
- **In a shutdown** the main screen says *Only this country's network works*,
  with the guide in your language.
- **About → Help people in censored countries:** *Help through this device*
  runs the computer's own Snowflake proxy for Tor while the app is open on
  iPhone and iPad, and while it runs on a Mac; Psiphon's Conduit for those who
  want to help all day.
- Not on Apple devices: Advanced mode (it would need what iOS gives no app),
  donation links (App Store rules), and sending only some apps through
  Shroudly (iOS allows that only on managed devices). Apple TV has no widgets
  and no browser, so web addresses are shown as text there.

Building and testing it: [apple/README.md](apple/README.md).

## On a server

A VPS or any always-on Linux machine can help people in censored countries
too: `shroudly --help-others` runs only *Help people in censored countries*
(a Snowflake proxy for Tor), with no window, no protection, and nothing of the
system touched. It is safe for the machine for the same reasons as on a
desktop: the people helped reach only Tor's relays through it, never the
machine or its network, and the sites they open see a Tor exit's address,
never the server's. It is not an open proxy, so nothing anyone does through
it is tied to the server's address. (*Share my connection* is the opposite:
what its users open leaves from your address, which is why it is only for
people you trust, never for strangers.)

One line sets it up as a service, as a user of its own:

```sh
curl -fsSL https://raw.githubusercontent.com/umutxyp/Shroudly/main/scripts/server/install-helper.sh | sudo sh
```

On Debian, Ubuntu, Fedora, RHEL and openSUSE (x86_64) it installs the newest
release's own package, so its dependencies come with it; on arm64 the
AppImage, unpacked. Where glibc is 2.35 or newer that is the Tauri build,
whose Snowflake proxy is a small program of its own (the Tor Project's
library); older systems get the Linux-Compat build, with Chromium's sandbox
on. The download is checked against GitHub's SHA-256 and a timer updates it
once a week. What it does:
`journalctl -u shroudly-helper -f` (a line when someone is helped, a summary
every hour); to take it all away: `sudo shroudly-helper-install --remove`.
The script is [`scripts/server/install-helper.sh`](scripts/server/install-helper.sh);
each release runs it on a real Ubuntu machine with systemd before it is
published.

## On a router

Since **2.7.3** Shroudly can run on the router itself, the way zapret does:
set up once, and every device on the network gets past the blocks with
nothing installed on it. That means phones, tablets, smart TVs, game consoles,
PCs and guests. It is the same Advanced mode engine as the desktop app
(`--router`), built for each router processor as one small static program
(about 200 KB). On the router it does the same things as on a desktop. It
sends a decoy ahead of each connection's first request and cuts the real one
so no packet carries the whole site name. It drops a censor's forged resets.
On a network that puts the stream back together first, it splits the TLS
record too. It changes only the start of each connection, so the line keeps
its speed.

On the router, as root (over SSH), one line:

```sh
wget -O- https://github.com/umutxyp/Shroudly/releases/latest/download/shroudly-router-install.sh | sh
```

(or `curl -fsSL … | sh` where there is curl). Where github.com is blocked,
the same files come from Shroudly's own host:
`wget -O- https://shroudly.codeshare.me/dl/shroudly-router-install.sh | sh`
(the script then downloads from there too). The script checks which build
runs on this processor and verifies its SHA-256. It adds the kernel parts the
packet queue needs and turns off the fast paths that would let packets skip
the firewall (flow offloading, hardware NAT). It sets up encrypted DNS where
it can and starts the engine at every boot. Then it tests sites this network
blocks, before and after. The TLS record split is turned on only if the
network needs it. `--status` shows what runs; `--remove` takes everything out
again and sets the router back as it was.

| Router | Works |
|---|---|
| **OpenWrt** 19.07 and later, on any router it runs on (GL.iNet, and TP-Link, Xiaomi, Netgear, Linksys, ASUS… with OpenWrt) | Yes: firewall4 (nft) or firewall3 (iptables); encrypted DNS with https-dns-proxy |
| **Keenetic** with Entware | Yes, with the "Kernel modules for Netfilter subsystem" component turned on in its web panel |
| **ASUS** with Asuswrt-Merlin and Entware | Yes; turn off "NAT Acceleration" in its web panel |
| **Raspberry Pi** or any Linux machine that is the network's gateway (systemd, iptables or nft) | Yes |
| A modem the internet provider locked (TTNet / Türk Telekom, Superonline, Vodafone, Turkcell… boxes on their own firmware) | **No**: no program can be run on it, zapret's included. Put a small OpenWrt router or a Raspberry Pi behind it and connect the devices to that. |

Processors: MIPS (both byte orders), ARMv6 and later (32 and 64-bit), x86
(32 and 64-bit). ARMv5 and older are not supported.

The devices' IPv6 web traffic is turned to IPv4 while it runs (the engine
changes IPv4 packets), only when the router has IPv4 at all. On a line with
IPv6 alone, IPv6 is left as it is. What the router alone cannot do, the
Shroudly app on a device still can (its own server, Tor, the automatic
techniques per site). The two work together: the app on a device behind the
router simply finds more sites already open.
The script is [`scripts/router/install.sh`](scripts/router/install.sh); each
change is tested on a real packet path (a device, a router with NAT running
the engine, a censor past it: [`tests/lab/router-lab.sh`](tests/lab/router-lab.sh)).

## Consoles and TVs, through your computer

Since **2.7.28**, a device that cannot run Shroudly can use the one on your
computer. Nothing is installed on the device or on the modem, and no
certificate is added anywhere:

1. On the computer: **Settings → Server and sharing → Consoles and TVs**, turn
   it on. The address to write is shown there. Linux asks for your password
   once (ports below 1024 and the firewall), Windows may ask once to let
   Shroudly through its firewall, and macOS 15 and newer asks to let it
   answer devices on your network.
2. On the device: its network settings, DNS on manual, that address in both
   boxes. Leave everything else on automatic.

The device appears under the switch as soon as it asks for its first name.

**How it works.** The computer answers the device's DNS questions from
encrypted DNS. A name this network blocks is answered with the computer's own
address, so that connection comes to Shroudly, which reads the site's name from
its first message and passes it on through the engine, byte for byte; nothing
is decrypted. Every other name gets its real address, so games, voice and
video go straight out at the line's full speed. Which names are blocked is
found by itself: from the site list, from what the engine learned on this
network, and by trying a new name once.

**What it does not do.** It helps where a site is blocked by its name or by
false DNS answers. It does not change what leaves the device directly (a
game's own UDP traffic, a server blocked by its address). While the computer
or Shroudly is off, the device has no DNS: put it back on automatic. Only
devices on your own network are answered, and only names that were sent here are
passed on, so it is no open proxy. A router build does the same for the whole
house without a computer left on ([On a router](#on-a-router)).

It was built and tested with stand-ins for these devices on Windows, macOS and
Linux, not yet with every console and TV. If yours does not get through, tell
us which one with *Something not working?*.

## Advanced mode (stateful DPI)

Iran's and China's DPI reassemble the whole TCP stream before inspecting it, so
splitting the ClientHello alone does not help. Advanced mode adds a
packet-layer backend, `shroudly-core-adv`. It injects a decoy copy of the first
packet with a low TTL, a bad TCP checksum and a scrambled SNI. The decoy reaches
the DPI and poisons its state, then dies before it reaches the real server.

Since **2.5.6** it also carries the TCP techniques GoodbyeDPI and zapret use
and that users on heavily filtered networks rely on. Each is a flag
(`core/src/raw_desync.h`):

- **Drops the forged resets** some networks inject to tear a blocked connection
  down (GoodbyeDPI `-p`). Only inbound 80/443 segments that match the forged
  signature are dropped — a payload-less RST whose IPv4 IP ID is in the tiny
  0x0–0xF range the reference tools key on (on Windows, an IPv6 RST with a zero
  flow label too; the Linux backend queues IPv4 only, as GoodbyeDPI's passive
  drop also does). A real server's reset normally carries a per-connection IP ID
  well above that window and is kept; the one genuine reset that lands inside it
  — Linux's socket-less reset for a closed port, sent with DF set and IP ID 0 —
  is recognised by that DF-with-zero-ID fingerprint and kept too, so a
  connection a real server refuses still fails fast. **On by default**, because
  it only ever removes a packet that matches the forged signature.
- **Measures the decoy's TTL** from the hop distance to the server, read off the
  SYN-ACK (GoodbyeDPI/zapret `autottl`), so the decoy dies just before the
  server instead of at a fixed guess; it falls back to the fixed TTL when the
  distance can't be measured. **On by default** (the decoy keeps its bad
  checksum, so a wrong guess still can't reach the server).
- **Sequence overlap** for the real first segment (zapret `split-seqovl`): the
  DPI reads overlap junk first while the server keeps the real bytes. Switchable,
  with a configurable size and pattern; **off by default**.
- **Cuts the real first segment** after the decoy (zapret `multisplit` /
  `multidisorder` at `1,midsld`): one byte into the name and in the middle of
  its second-level label (`r|emote-auth-gateway.dis|cord.gg`), so no segment
  carries the name a filter matches on, even one the decoy does not fool.
  Programs that ignore the proxy (Lampcord, for one) get nothing else, since
  they only meet Advanced mode at the packet layer. Every TCP receiver puts the
  parts back together. **On by default** (`--split on`); `--split disorder`
  sends the last part first, `--split off` sends it whole. A lab in the test
  run checks it on a real packet path: network namespaces, a router that drops
  any packet carrying the blocked name, and the engine on NFQUEUE
  ([`tests/lab/advanced-lab.sh`](tests/lab/advanced-lab.sh)).
- **Faked split / faked disorder** (zapret `fakedsplit` / `fakeddisorder`): the
  ClientHello is split into two real segments with a low-TTL junk fake at the
  boundary, in order or with the second real part sent first. Selectable by
  flag; the decoy stays the proven plain fake **by default**.

- **On when needed.** Always available under Settings on Windows and Linux.
  The [autopilot](#autopilot) turns it on by itself when a site that no
  technique opens, or one that connects and is then cut, shows that this
  network needs it.
- **Asks first.** Turning it on shows a Windows UAC prompt or a Linux password
  prompt (polkit). Shroudly itself keeps running as a normal user.
- **Always reverted.** The packet hook and any firewall rule go away on stop,
  on crash, and when Shroudly quits.
- **Graceful fallback.** If the backend can't start, the default engine keeps
  running.
- **QUIC forced to TCP.** Browsers try blocked sites over HTTP/3 (QUIC, UDP
  443), which never enters Shroudly's TCP proxy and so is filtered directly —
  YouTube and Google can break even with Shroudly on. Advanced mode drops the
  QUIC *Initial* packet, exactly as GoodbyeDPI and zapret do, so the browser
  falls back to TCP, which Shroudly handles. Non-blocked sites simply lose
  QUIC's small latency benefit and keep working over TCP. On by default; can be
  turned off. IPv4 only (IPv6 QUIC is passed through unchanged).
- **Decoy packets for Discord voice.** A censor can fingerprint the first
  datagrams of a Discord voice call (its 74-byte IP-discovery request and the
  STUN binding requests). Advanced mode sends a few low-TTL decoy datagrams of
  the same size ahead of the first one or two real datagrams of each call, so
  the filter's pattern-match is poisoned before the real media goes out. On by
  default; can be turned off.
- **Encrypted DNS for programs that ignore the proxy.** A program that does not
  use the system proxy (a Discord bot on Node, a game launcher, a command-line
  tool) asks the network's DNS, which on a censoring network forges the answer:
  the program then reaches the block page and fails with a certificate error
  (`ERR_TLS_CERT_ALTNAME_INVALID`), whatever happens to its TLS. With DNS
  anti-poisoning on, Advanced mode answers every program's plain DNS question
  (UDP port 53) from Shroudly's encrypted DNS, or the DNS server you chose, as
  if from the server it asked. Only a public address or "no such record" is
  answered; a name encrypted DNS does not know (an intranet, a VPN's own names),
  a private address or no answer in time, and the question goes on to its own
  server unchanged, so local names keep working. Answers the network's DNS
  forged before are emptied from the system's DNS cache when it comes on (or
  programs would keep getting them without asking). Windows: IPv4 and IPv6;
  Linux: IPv4. Checked on a real packet path in both labs.

> The QUIC and voice ones only help where the **network** is what blocks QUIC or the voice
> packets. If a censor blocks Discord's voice servers by **IP address**, no
> packet trick reaches them — that needs a VPN. Shroudly says so rather than
> looking like it works.

| OS | Backend | Needs |
|----|---------|-------|
| Windows x64 | WinDivert 2.2 (signed driver, bundled) | Administrator (UAC prompt) |
| Linux x64 / arm64 | NFQUEUE + raw socket (`iptables`, else `nftables` rule) | Password prompt via `pkexec`. Nothing to install: the queue is spoken over netlink by the engine itself ([`core/src/nfq.c`](core/src/nfq.c)), so it works on every distribution as it comes, Arch and CachyOS included (before 2.6.20 it needed libnetfilter_queue) |
| Windows on ARM | — | Not available: WinDivert has no ARM64 driver |
| macOS | — | Not possible: macOS has no packet-divert interface without an Apple-signed Network Extension |

> Some antivirus products flag WinDivert, as they do for every tool built on
> it. It is only loaded while Advanced mode is on. If yours blocks it, see
> [If your antivirus blocks Shroudly](#if-your-antivirus-blocks-shroudly).

See [`core/src/CAPABILITIES.md`](core/src/CAPABILITIES.md) for the full threat
model and test results.

---

## Where it works, and what it does about each kind of filter

Censors combine a few techniques, and each needs a different answer. What
Shroudly does on its own, without the user having to know any of this:

| Filter | Where (examples) | What Shroudly does |
|--------|------------------|--------------------|
| **Forged DNS answers** (block page, sinkhole, injected reply) | Turkey, Iran, Russia, Indonesia, India, Pakistan, China | Encrypted DNS over 17 routes from 6 operators (below). Plain-DNS answers that point at any of ~180 known block pages from 24 countries are refused. |
| **Blocked encrypted DNS** | Iran, China, Turkmenistan | Routes reached by address with no name to filter on, plus routes by name through the engine on addresses shared with millions of sites. Routes that fail rest and are retried; the one that works is remembered. |
| **Name (SNI) filtering on the first packet** | Turkey, Russia, India, Pakistan, many ISPs | Desync techniques, learned per site. |
| **Filters that follow the whole connection** | Iran, China, Russia | Noticed when a site connects and is then cut (a stall halfway through a record, a reset, a request never answered): the next connection tries another technique, and the user is told, with Advanced mode offered where the machine has it. |
| **A site's addresses abroad blocked, its cache in the country open** | Iran (YouTube's videos from Google's caches in Iranian networks) | When every technique fails at the addresses encrypted DNS gives, the network's own DNS is asked too; a different public address it gives (the country's cache) is tried, and kept for the site while it works ([#37](https://github.com/umutxyp/Shroudly/issues/37)). A network DNS that answers slowly gets five seconds, and one that does not answer in time is asked again next time, not given up on ([#43](https://github.com/umutxyp/Shroudly/issues/43)). |
| **Blocking by server address, protocol whitelisting, shutdowns** | Russia's throttling of some hosting providers and its block of Roblox's servers, Iran during shutdowns | Cannot be fixed by any technique that leaves the address unchanged. Shroudly says so plainly and points to a VPN, rather than looking like it works. |

When DNS answers on a network match a country's known block pages, the log
says which, as a clue for whoever reads it. What Shroudly does about a network
is decided by what the network does, the same way everywhere: Advanced mode is
offered once a site connects and is then cut, never because of which country
the network resembles.
Another VPN or bypass tool running alongside (Cloudflare WARP, for one) is
named in the window until it is closed, because two tools rewriting the same
connections is the most common reason nothing works.

Block-page addresses come from [OONI's blocking fingerprints](https://github.com/ooni/blocking-fingerprints),
without anything in shared cloud space that could later belong to a real site.
Background: [Iran's 2026 shutdowns](https://arxiv.org/html/2603.28753v1),
[China's QUIC SNI filtering](https://gfw.report/publications/usenixsecurity25/en/),
[Russia's 16 KB throttling](https://en.zona.media/article/2025/06/19/cloudflare).

### Encrypted DNS routes

| Kind | Routes |
|------|--------|
| By address, no name in the handshake | Cloudflare (1.1.1.1, 1.0.0.1, 162.159.36.1, 162.159.46.1), Google (8.8.8.8, 8.8.4.4), Quad9 (9.9.9.9, 149.112.112.112), AdGuard unfiltered (94.140.14.140/141), OpenDNS (208.67.222.222/220.220), DNS.SB (185.222.222.222, 45.11.45.11) |
| By name, through the engine | Cloudflare's shared front end (104.16.248.249, 104.16.249.249), Mullvad (194.242.2.2) |

All over HTTP/2, one connection per route, each certificate checked against
the resolver it claims to be. Lookups race the best route, then two more of
other kinds, then the rest.

---

## Discord app mode

The Discord app checks for updates before it opens, with its own native
updater. That updater ignores the system proxy, so Shroudly never sees it. On
macOS and on older Windows it also speaks at most TLS 1.2, where the server's
certificate travels unencrypted: a filter can read `discord.com` in the
server's reply and cut the connection, and nothing done on the client side
helps, Advanced mode included. That is why Discord can sit on
*Checking for updates* while discord.com works in the browser.

Discord app mode fixes it on Windows, macOS and Linux, without admin rights, for
every Discord build: Stable, PTB, Canary and Development.

- Shroudly runs a small relay on `127.0.0.1` (port 10809, or the next free
  one). It forwards only `GET`/`HEAD` requests for Discord's own domains, and
  only from this machine.
- Each request goes to Discord over **TLS 1.3**, which keeps the certificate
  encrypted: through the engine while protection is on, directly while it is
  off. Download links and redirects come back through the relay too.
  Packages are passed on unchanged, and Discord checks each one against the
  SHA-256 in its manifest.
- To point Discord at the relay, Shroudly adds **one line to another app's
  file**: `"NEW_UPDATE_ENDPOINT": "http://127.0.0.1:10809/"` in Discord's
  `settings.json`. The [autopilot](#autopilot) does this by itself when
  Discord is blocked on the network, and says so. An endpoint you set yourself
  is never touched.
- The line is removed when you turn the mode off, when you quit Shroudly, and
  by the Windows uninstaller, so a Discord started without Shroudly connects
  as it always did. It stays across logout and shutdown, so a Discord that
  starts at login finds the relay as soon as Shroudly is up.
- Discord reads the line when it starts. A Discord that is already open and
  stuck before its window (it holds no connection to Shroudly at all) is
  restarted by itself; one that already works through the system proxy is
  left alone, so a call is never cut.
- Discord holds two apps since December 2026: the one before, and **Phoenix**,
  its rewrite, which you can pick in Discord's settings. Phoenix takes the
  system proxy, and takes it up while it is open too, within seconds. Since
  2.7.27 it is given two minutes for that before it is restarted, and a
  restart opens the one you picked, through Discord's own launcher.
- On macOS, the system may ask once before Shroudly can change another app's
  files.
- On Linux (since 2.7.28), the `.deb`, `.rpm` and `.tar.gz` packages hold only a
  launcher, which downloads Discord the first time you open it. It has a settings
  file of its own, `~/.config/discord/launcher_settings.toml`, so the line goes
  there too (`new_update_endpoint`). RPM Fusion's launcher reads no file at all:
  until Discord has been downloaded, Shroudly puts a copy of its menu entry in
  `~/.local/share/applications` that starts it through Shroudly, and removes it
  afterwards. Flatpak's Discord is updated by Flatpak, but on GNOME its sandbox
  hides the system proxy from it: it gets one option in its
  `discord-flags.conf` instead (`--proxy-pac-url`). Snap's Discord uses the
  system proxy only.

If Shroudly is removed on macOS without being quit first (after a crash, say),
delete that line from Discord's `settings.json` yourself.

Discord app mode is only about the **updater**. Voice calls are different:
Discord sends voice media over UDP, and a censor can recognise the first
datagrams of a call and block it. Where that block is on the network rather than
on Discord's servers themselves, [Advanced mode](#advanced-mode-stateful-dpi)
sends decoy datagrams ahead of the real ones to defeat the pattern-match. If the
voice servers are blocked by IP address, no packet technique reaches them and a
VPN is the only answer.

---

## Games and apps mode (Roblox)

Some programs bring their own HTTP library and never look at the system proxy.
Roblox's programs are the best-known case: on a network that filters Roblox,
roblox.com opens in the browser through Shroudly while the installer stops at
*Continue installation without flag settings from clientsettingscdn.roblox.com*
and neither the player nor Roblox Studio can reach a single Roblox server. The
one proxy setting they do read is the `HTTPS_PROXY` environment variable, and so
do many other games, launchers and command-line tools.

Games and apps mode sets it, on Windows and macOS, without admin rights:

- Shroudly runs a small HTTPS proxy on `127.0.0.1` (port 10810, or the next
  free one). It only tunnels (`CONNECT`), and only for this machine. Each
  tunnel goes to the engine **by name**, so the engine's encrypted DNS and its
  desync apply exactly as they do for the browser; while protection is off it
  goes out directly. The local network is always reached directly, and so
  are names your own DNS puts on a private network (a company's internal
  servers), which are never sent to public resolvers. A private answer that
  is a known block page (such as 10.10.34.34), and a `0.0.0.0` / `::` answer
  (how DNS filters say "blocked"), still go through the engine.
  With *only listed sites*, only listed sites go through the engine here
  too. Tunnels to this machine itself, or to link-local addresses, are
  refused.
- It puts `HTTPS_PROXY=http://127.0.0.1:10810` (and a `NO_PROXY` for the local
  network) in your session. On **macOS** that is `launchctl setenv`: every app
  the system starts afterwards gets it, from the Dock, from Finder, or from a
  browser opening a Roblox link — Roblox closes and starts itself again to join
  a game, and the new copy gets it too. It is held in memory and gone after
  logout. On **Windows** it is your user environment, and Explorer is told
  about the change: programs started from the Start menu, the desktop or File
  Explorer get it.
- On **Windows**, a link clicked in a browser (the website's *Play* and *Edit*
  buttons: `roblox-player:`, `roblox-studio:`) is started by the browser, which
  keeps the environment it started with, usually from before Shroudly. So
  while the mode is on, Roblox's links (whichever program handles them:
  Roblox's own, or a Bloxstrap-style launcher) go through Shroudly, for your
  user only and without admin rights: Windows runs Shroudly for the link, and
  Shroudly starts the link's own program with the setting and steps aside.
  The link never depends on Shroudly: with Shroudly stopped, quit or killed it
  opens its program exactly as before. Each link is put back exactly as it was
  wherever the setting is removed (below); one that Roblox wrote again since
  (an update) keeps what Roblox wrote.
- A program reads it when it starts, so what was already open, and on Windows
  what a browser that was already open starts other than by a link (it keeps
  its old environment: an installer opened from the download bar), goes
  around Shroudly. Shroudly checks what actually happens,
  not just that the setting was written: a Roblox program that has run for
  half a minute without a single request reaching Shroudly is going around it.
  Where Roblox is blocked, such a **player** is restarted through Shroudly (or
  through the Bloxstrap-style launcher that handles Roblox's links, whatever
  its name), and such an **installer** (the player's or Studio's) is stopped
  and Roblox's current one is fetched through the engine, checked to be signed
  by Roblox Corporation, and started through Shroudly instead. **Roblox
  Studio** is never closed by Shroudly, since it may hold work that is not
  saved: the user is asked once to save, close and reopen it. Should a Studio
  go around Shroudly again, the same advice would not help, so the user is
  told once what does, naming the program that started it when Windows says
  (one that was open before Shroudly). A player that still
  does not get through after two restarts is left to Advanced mode. The first
  program, and the first Roblox connection, to go through the mode are logged.
  The Microsoft Store edition of Roblox runs in a sandbox that cannot reach
  Shroudly on this computer; Settings says so.
- The [autopilot](#autopilot) turns the mode on by itself where Roblox is
  blocked, and says so. A proxy you set yourself (for your session or, on
  Windows, for the whole machine) is never replaced, and an `HTTPS_PROXY` of
  your own is never removed: `SHROUDLY_APP_PROXY`, set alongside, marks which
  value is Shroudly's.
- It is removed when you turn the mode off, when you quit Shroudly, at logout
  and shutdown, by a watchdog within a second if Shroudly is killed (also
  with everything it started, as Task Manager's "End process tree" does: on
  Windows the watchdog runs outside Shroudly's process tree), at the
  next sign-in after a power cut (Windows), and by the Windows uninstaller,
  and Roblox's links with it. A
  program started without Shroudly connects as it always did. One that was
  started while the mode was on keeps the setting it started with until it
  is restarted; if such a program cannot connect after you quit Shroudly,
  restart it.

Game traffic itself (Roblox's UDP) does not use a proxy and goes direct; it is
the HTTPS part — sign-in, the game list, joining, assets — that filters block.

Linux has no single place every desktop reads the environment from, and Roblox
has no Linux client, so the mode is not offered there.

That Roblox Studio honours the setting is tested for real on every change: on a
Windows CI machine, Studio's current installer is fetched through the engine and
run with the setting, and Studio itself then runs for a minute; every
connection Roblox's programs make must go through Shroudly
([`tests/net/studio.test.js`](tests/net/studio.test.js)). The same machine then
opens Studio by its `roblox-studio:` link from a program without the setting,
as a browser open since before Shroudly does: around Shroudly before the mode
takes the link over, through it after, and through it from the Start menu
([`tests/net/link-handlers.test.js`](tests/net/link-handlers.test.js) does the
same with a link of its own on every Windows machine, x64 and ARM).

## Autopilot

The people Shroudly is for do not read settings or banners: when something
does not open, the app "does not work". So whenever Shroudly can tell what is
in the way, it does what they would otherwise have had to do, and then says
what it did in one line, as a notification and in the window
([`electron/autopilot.js`](electron/autopilot.js)).

| It notices | It does |
|---|---|
| Discord is blocked on this network and a Discord app (any build) is installed | Turns on [Discord app mode](#discord-app-mode); restarts a Discord stuck before its window |
| Roblox is blocked on this network | Turns on [Games and apps mode](#games-and-apps-mode-roblox); restarts a player or installer that goes around Shroudly; asks the user to reopen a Roblox Studio that does |
| A site no technique opens, or one that connects and is then cut, or one that a technique opened a moment ago and that then gets no answer at all (the site is up, so the silence is the network's) | Turns on [Advanced mode](#advanced-mode-stateful-dpi) (Windows, Linux) after saying why; the system asks for permission |
| A service's servers (Discord, Roblox) take no connection at all, while the internet works: the network blocks them by address | Says so in one line, once a network: no technique on the computer gets past that, only a VPN. Checked directly before it is said, so a computer that is offline is never told this |
| A program that goes around Shroudly (a Discord bot on Node or Python, a command-line tool, a launcher) is stopped by this network: it connects to a block page the network's DNS sent it to, or straight to a service or site this network stops at the handshake | Turns on [Advanced mode](#advanced-mode-stateful-dpi) (Windows, Linux), naming the program; the system asks for permission. Read from the system's connection table, where a program that failed at once still shows by the closed connection it left, and on Windows from the system's DNS cache: a network that resets the handshake leaves a connection there for milliseconds, while the name the program looked up itself stays for minutes ([#48](https://github.com/umutxyp/Shroudly/issues/48): Serein, a native Discord client). A site's addresses come from encrypted DNS, so the network's DNS is never told the sites. Shroudly's own processes and the apps a mode already carries never count, and it is looked for only on a network that shows a filter ([`electron/around-watch.js`](electron/around-watch.js)) |
| Encrypted DNS is off and the network forges answers | Turns it back on |
| A program sends everything to a proxy on this computer where nothing runs any more (a proxy tool that has gone, e.g. ByeDPI's `127.0.0.1:1080`) | **Discord Drover** (`version.dll` + `drover.ini` beside Discord): moves both files into Shroudly's folder, with a note saying how to put them back, and restarts Discord. **The system's manual proxy**: switched off, its address kept (Windows; macOS and Linux already did). **`HTTPS_PROXY` for programs**: Shroudly's in its place while Games and apps mode is on, the old one back afterwards. **Any other program** (Windows): named, with what to remove. A proxy that runs is never touched |
| Windows' WinHTTP proxy (`netsh winhttp`) points at a program that is gone: Windows Update, the Microsoft Store and some programs stop connecting | Says so and offers to clear it (one administrator prompt) |
| Android: the Wi-Fi network's proxy points at a proxy on the phone where nothing runs (no app may change it) | Says so when the app opens, with a button to Wi-Fi settings; turning Proxy only off while the network's proxy still points at it posts a notice to set it back |
| A Microsoft Store app in an app container (the Store, a UWP app or game, the Xbox app's sign-in) is in use and cannot reach Shroudly: Windows keeps app containers off loopback addresses unless they have a loopback exemption | Adds the exemption for each one that uses the network, sign-in brokers included, with one administrator prompt; with none in use (a program in an app container with a window on screen, or one a desktop Store app opened just now called on) nobody is asked, and a desktop program in a package (Windows Terminal, a Store version of a desktop app) is no sign by itself, and an account that cannot give administrator permission is never asked by itself (Windows; [`electron/store-apps.js`](electron/store-apps.js)) |

How it knows a service is blocked: by a check of its own
([`electron/blockcheck.js`](electron/blockcheck.js)): the system's DNS answers
with a block page, a sinkhole or nothing, or a TLS handshake made directly fails
twice in a row, while the same name works through Shroudly; a service that is
down is never taken for a blocked one. The check runs when protection starts
with the service's app installed, so the mode is on before the app is opened,
and whenever the engine reports something about one of the service's own names
(one that needed a technique, that no technique opened, or that the engine
believes is cut after it connects; one stalled connection alone is not
enough). Third parties the services embed (GIFs, captchas) do not count. What
was learnt is checked again after six hours and forgotten when the network
changes. Nothing is decided from which country the computer is in.

It stays out of the user's way: a switch the user turned off by hand (also
before the autopilot existed) stays off for two weeks; a mode that could not be
turned on (a permission the user did not give, a proxy of their own in the way)
is not tried again by itself that session; Advanced mode's permission prompt
comes at most once a session, and not again by itself for two weeks once
declined, also at a prompt the user started; so does the Store apps' one (one
left unanswered is asked again the next session), and only the exemptions
Shroudly added are ever taken out again (the switch in Settings, the
uninstaller), never one the user had; a program that may hold unsaved
work (Roblox Studio) is never closed; a Discord that works through Shroudly
(any of its processes holds a connection to it) is never restarted; and only
the Roblox player that goes around Shroudly is restarted, never another one in
a game through it, at most twice in ten minutes.

## What Shroudly cannot fix

Shroudly gets past filters on your network. It never changes your address, so
it cannot help when the **service itself** turns you away because of where you
are. Some services refuse whole countries: because a law there requires a
separate local edition (Roblox in Vietnam, for example, sends people to Roblox
VN), or because of sanctions or their own policy (some AI services, games and
stores). They decide from your address, account or payment country, and
getting past the network's block, which Shroudly does, only uncovers the
service's own refusal.

Shroudly tells the two apart the same way in every country, from what the
service does rather than from where you are: when a site answers but says it
does not serve you (HTTP 451, or a page saying the service is not available
in your country or region), the site test in Settings says so instead of
suggesting another technique, and a site whose own page keeps being cut off
(as often as Shroudly needs before it believes a cut) is checked once and
explained in the window. A plain "access denied" is not taken for a refusal:
storage and CDN servers answer that way to everyone. A site that completes
the handshake and then says nothing is reported with both possible causes,
because a network that stops connections once they are made looks exactly
the same from here. Only a connection that leaves from another country gets
around a real refusal, and the service may treat that as breaking its rules
(Roblox does).

Nor can it bring back a connection that is cut. When a country cuts its link
to the rest of the world and only sites inside it still open, Shroudly says
**"Only this country's network works"** (it checks by opening well-known
sites inside the country with their real certificates, so a hotel's sign-in
page is not taken for it), on the desktop, Android, iPhone and iPad. What can still help
then is a connection that still reaches the world: a server you name under
**Your own server**, or a friend's computer with **Share my connection** on.
The [wiki's guide to shutdowns](https://github.com/umutxyp/Shroudly/wiki/Shutdowns-en),
in all 31 languages, explains both and what to prepare beforehand.

Some shutdowns are not total: they let through a list of allowed sites,
judged by the first message of each connection. There Shroudly's decoys
(Advanced mode on Windows and Linux, and the default engine on Linux) carry
the name of a large site of your own country instead of a scrambled one: the
country a shutdown showed, or your system's time zone. It cannot help where
the allowed list is of addresses rather than names.

---

## The automatic site list

By default everything goes through Shroudly, so no list is needed: any site
that is blocked opens, including ones nobody has heard of yet. Settings also
offer **only listed sites**, for people who want everything else to connect
directly. That list maintains itself:

- **Services, whole.** Each service is listed with every domain it needs: Roblox
  with its CDN, sign-in captcha and age check; YouTube with its video servers
  and the attestation host playback needs; Discord, Steam, Epic, Riot,
  Telegram, Signal, Wattpad and the rest likewise. A service listed without its
  CDN or captcha loads broken, which is worse than not listing it.
  ([`scripts/site-list/families.json`](scripts/site-list/families.json))
- **Measured every week.** A GitHub Actions job reads
  [OONI](https://ooni.org)'s measurements of the last 30 days in more than 30
  filtering countries, Turkey first. A site from
  [Citizen Lab's test lists](https://github.com/citizenlab/test-lists) that is
  blocked there is added. It is dropped again once the last 30 days of
  measurements show it open in every country that had blocked it, or when
  nobody has measured a block for 90 days. In between, when the numbers are not
  clear, it stays, so the list does not flap while a block comes and goes.
- **Within a policy.** Gambling, adult content, piracy, drugs and extremist
  material are never added, whatever the measurements say. Shared
  infrastructure (Google, Cloudflare, Akamai, AWS) is never listed whole, or
  half the internet would be routed by accident. Some sites are left out by
  the maintainer's decision because of where they stand legally in Turkey.
  They still open in the default mode.
  ([`scripts/site-list/policy.json`](scripts/site-list/policy.json))
- **Watched every day.** What nobody measures is read from the news: once a
  day a second job asks a search service ([Exa](https://exa.ai)) for new blocks
  in the countries Shroudly is used in (the public live total says which). A
  block counts only when pages of at least two different publishers write the
  address out; it goes as soon as two say it was lifted, and one that nobody
  has written about for 60 days is asked about again. No user, no site a user
  opened and no number of any single device is part of this.
  ([`scripts/watch`](scripts/watch))
- **Told in the app.** When a site stays shut, Shroudly says why, where that is
  known: blocked in your country (and since when), or down for everybody, by
  the service's own status page. Where the internet itself is being cut
  ([IODA](https://ioda.inetintel.cc.gatech.edu) measures it; news alone is not enough)
  and Tor is off, it suggests turning Tor on while that still works. All of it
  is one file about every country, looked up on the device
  ([Privacy](#privacy)).
- **Fail-safe.** A country whose data cannot be fetched changes nothing. A run
  that would shrink the list by more than half is refused. The app keeps
  the list it shipped with if the published one cannot be fetched or does not
  look right.
- **Published as data, not as commits.** The list lives on the `site-list`
  branch, so main's history stays readable. The app fetches it about once a
  day, only while protection is on and through the engine (see
  [Privacy](#privacy)).
- **Yours if you want it.** Edit the list in Settings (Connection → Routing)
  and it becomes your own:
  it stops updating, until you choose *Use the automatic list* again.

## Features

- **One button** — start and stop protection; it can start with your computer, from the tray.
- **A map, the same on every device** — your own place, the countries named in your language and, in numbers only, where Shroudly is open right now; drag it, zoom it. On computers, iPads and tablets the sites and the way each one opened stand beside it. Dark, light or liquid glass, in nine accent colours.
- **Light in the background** — the window is closed for real, not hidden, when it goes to the tray or sits unused for three minutes; protection keeps running without it, with nothing in the taskbar or the Dock, only the tray / menu bar icon (or not even that: Settings can hide it, and starting Shroudly again opens the window). Protecting in the background, Shroudly 2.5.3 uses about 30–75 MB depending on the OS, about half of what 2.5.2 did ([measured](tests/e2e/app.test.js) by every [Tests](.github/workflows/test.yml) run).
- **Cross-platform** — native builds for Windows (10 and 11: 64-bit, ARM64 and 32-bit; 7, 8 and 8.1: one installer for 32- and 64-bit), macOS and Linux (x64, ARM64 and 32-bit ARM), an Android app for phones, tablets and TVs, and an iPhone, iPad, Mac and Apple TV app.
- **Android** — one small APK for every phone: a local VPN that sends every app through the same engine, UDP (games, voice) and apps' own DNS included, with a Quick Settings tile and Always-on VPN ([details](#android)).
- **Android TV and Google TV** — the same APK in the TV's row of apps, used with the remote; every app on the TV (YouTube, browsers, streaming apps) goes through it ([details](#android-tv-and-google-tv)).
- **No admin rights, no driver** in the default mode — it runs as a normal program.
- **Learns what works** — tests each blocked site and remembers the technique that opens it; switches technique by itself if a network starts cutting a site. From 2.7.28 each network has a memory of its own, on every device: coming back home, to work or to mobile internet, the sites you use open at once instead of being searched again.
- **Encrypted DNS** — on by default, over routes that are hard to block, refusing known forged answers.
- **Autopilot** — notices what is in the way and fixes it by itself: turns on the mode an app needs where its service is blocked, restarts a program stuck around Shroudly, turns on Advanced mode when a site needs it; then says what it did, in one line ([details](#autopilot)).
- **Discord app mode** — lets the Discord app (every build) update and open through Shroudly on Windows, macOS and Linux ([details](#discord-app-mode)).
- **Games and apps mode** — Roblox, Roblox Studio, League of Legends, VALORANT, their installers and other programs that ignore the system proxy go through Shroudly too, on Windows and macOS; turned on by itself where Roblox or Riot Games is blocked ([details](#games-and-apps-mode-roblox)).
- **Advanced mode** — packet-level desync for networks that follow whole connections, on Windows and Linux. On Windows it repairs a driver another program left behind, or a folder Windows cannot load the driver from, by itself.
- **Your own server** — every site through a server you name, as a `socks5://`, `http://`, Shadowsocks `ss://`, VLESS `vless://` or Trojan `trojan://` link (VLESS and Trojan over TCP, a WebSocket or HTTPUpgrade, with TLS or without; not REALITY, gRPC or XHTTP): tested before it is used, and the window says so if it stops working; while it works, the main window says which address sites see ([#66](https://github.com/umutxyp/Shroudly/issues/66)), and DNS goes through it too, so nothing leaks to your provider or the resolvers ([#67](https://github.com/umutxyp/Shroudly/issues/67)). For a shutdown, when a server inside the country still reaches the world; on the desktop, Android, iPhone and iPad.
- **Share my connection** — off until you turn it on: people you give its link to use your connection through Shroudly, from Shroudly's *Your own server* or any Shadowsocks app, on the same network or (where the router opens a port by UPnP) over the internet. They reach only sites, never your computer or home network; nothing is recorded of what they open. Desktop.
- **Help people in censored countries** — off until you turn it on: on a computer, a Snowflake proxy for the Tor network, so people where Tor is blocked reach it through your connection (strangers using Tor: what they open stays encrypted, they cannot reach your computer or network, and nothing is recorded); on Android while protection is on and the phone charges on Wi-Fi, and on iPhone, iPad and the Mac while the app is open or running, the same proxy inside Shroudly (or the apps made for it, Psiphon's Conduit and Orbot's Kindness Mode). Now and then, while protection works, the main window asks whether you would like to; each "Not now" doubles the wait, from a week, and it is never asked where Tor itself is blocked. A server can help too ([details](#on-a-server)).
- **Decoys a whitelist lets through** — where a shutdown lets only a list of allowed sites through, Shroudly's decoys carry the names of large sites of your own country, so the real connection behind them gets through ([what it cannot fix](#what-shroudly-cannot-fix)).
- **Tor, only as the very last way, and only if you say yes** — a site that every technique failed to open can go through the Tor network (via Snowflake). Tor is much slower, so Shroudly asks first: a notification (a message on the screen on Android TV) and a card in the app with **Use Tor** and **No**, never a window of its own; the answer is kept and Settings changes it. Once allowed, a site reaches Tor in about 18 seconds instead of 45, and its other names (images, API) sooner still ([#77](https://github.com/umutxyp/Shroudly/issues/77)). Shroudly tells you when a site opened only through Tor, in words for the device (slower; videos on a TV may load slowly); when Advanced mode comes on, those sites try it first. Where Snowflake and Tor's usual bridges are blocked, bridges you have (from bridges.torproject.org, the Telegram bot @GetBridgesBot or a friend) can be pasted under *Your own bridges*, and Tor tries them first (from 2.7.28 a switch turns them off without deleting them); *Apps always through Tor* sends a chosen app through Tor as a whole: well-known ones by their sites, and from 2.7.23 any app or program on the device (Android 10 or newer, Windows, macOS and Linux; not on iPhone, iPad, Apple TV or the Mac App Store app, where the system does not say whose connection it is). Calls and games of a chosen app keep going the usual way, since Tor carries no UDP.
- **Oblivious DNS (ODoH)** — as your DNS server on the desktop: each question goes encrypted through a relay, so no single server knows both who you are and what you look up.
- **On a router** — one line on OpenWrt, Keenetic, ASUS Merlin or a Linux gateway such as a Raspberry Pi, and every device on the network gets past the blocks with nothing installed on it ([details](#on-a-router)).
- **Consoles and TVs, through your computer** (from 2.7.28; off until you turn it on, Settings → *Server and sharing*) — for a PlayStation, Xbox, Switch or smart TV, which cannot run Shroudly: write this computer's address as the device's DNS, and nothing is installed on it ([details](#consoles-and-tvs-through-your-computer)).
- **Check my connection** (from 2.7.28, Settings) — one press, about ten seconds: whether the trouble is between you and your modem, on your provider's line, in voice calls (UDP), or with sites blocked on this network. Measured without Shroudly in between, so a weak Wi-Fi is not looked for in it. Windows, macOS, Linux and Android.
- **Steps aside for a Wi-Fi's sign-in page** (from 2.7.28, Windows, macOS and Linux) — a hotel's, a dormitory's or an airport's network answers nothing until its page is filled in. Shroudly notices it, lets that page open and offers it in the window, and carries on by itself once you are signed in. With your own server set, only the sign-in page's own names step aside.
- **Says what is in the way on phones** — a DNS profile or app (AdGuard, NextDNS, 1.1.1.1, Android's Private DNS) that answers apps' lookups before Shroudly is noticed and named, with where to turn it off; right after a start it reminds that an app already open may need to be reopened once.
- **Its own lists where GitHub is blocked** — the site list and the ad list come through a CDN front (another site on GitHub's CDN) when GitHub does not answer.
- **iPhone, iPad, Mac and Apple TV** — the same engine as a VPN on the device: live stats, ad blocking, a DNS server and a server of your own, widgets and Control Center ([details](#iphone-ipad-mac-and-apple-tv)).
- **Share Shroudly** — the Android app (the APK from GitHub) sends itself to another phone over Bluetooth or a nearby-share app, for when its download page cannot be reached.
- **Follow Shroudly** — a tab of its own in every app (computers, Android phones and TVs, iPhone, iPad, Mac, Apple TV) with its developer's accounts, where news and urgent notices are posted first, and Codeshare's ([links](#follow-shroudly)).
- **What changed, after each update** — once, in your language: on the desktop, Android, iPhone and iPad.
- **Tells you what is going on** — another VPN or bypass tool fighting it, a site the network cuts, encrypted DNS blocked, what the autopilot did: said plainly, in one line.
- **Never breaks your connection** — your proxy settings are saved before Shroudly changes them and put back on stop, crash, forced kill, shutdown, power loss (at next sign-in) and uninstall.
- **Routing** — everything through Shroudly (the default), or only the sites on a list, with the rest — banking, government — connecting directly. The list keeps itself current ([how](#the-automatic-site-list)); you can also write your own.
- **Proxy only** — the third choice under Routing: Shroudly changes nothing on the computer and runs as a proxy on `127.0.0.1:10808` (SOCKS5 and HTTP on one port, which you can change). Only the programs you set to that address go through it, so another VPN or proxy program can run beside it. The system proxy is put back at once, the Discord, Games and apps and Advanced modes go off meanwhile, and Shroudly turns nothing on by itself; they come back when you choose another option.
- **Port conflicts handled** — if another program holds its port, Shroudly moves to a free one and remembers it.
- **Honest live stats** — connections, bytes and techniques applied are real counters from the engine.
- **Automatic updates** — for every package: Windows, macOS, AppImage, `.deb`, `.rpm` and `.pacman`; the Android app tells you when a newer version is out.
- **31 languages**, detected automatically, including those of the countries that filter the internet hardest (Azerbaijani, Persian, Russian, Turkmen, Burmese, Vietnamese and more).

## What it runs on

| | Minimum | Notes |
|---|---|---|
| Windows 10 and 11 | **Windows 10** (64-bit Intel/AMD, ARM64, or 32-bit) | The window is drawn by Microsoft Edge WebView2, which Windows 11 and nearly every Windows 10 already have; where it is missing, the installer fetches it from Microsoft. The installer for Windows 10 and 11 offers the Windows 7 and 8 one when it is run on an older Windows. |
| Windows 7, 8 and 8.1 | **Windows 7 SP1** (64- or 32-bit, one installer for both) | The same app and engine on Electron 22, the last that runs there, with Windows' Universal C runtime beside the engine; it updates from its own feed. Not there: the last way out through Tor (the Tor Project's Tor needs Windows 10) and Advanced mode on 32-bit Windows. |
| macOS | **macOS 12 Monterey** (Intel or Apple Silicon) | Older versions are told so by macOS itself rather than failing to launch. |
| Linux | **glibc 2.35+** with WebKitGTK 4.1 — Ubuntu 22.04, Debian 12, Fedora 36, Arch, openSUSE Tumbleweed or newer | .deb for Debian/Ubuntu (x64 and ARM64), .rpm for Fedora/openSUSE, .pacman for Arch/Manjaro: each brings WebKitGTK with it. The AppImage (x64, ARM64) uses the system's WebKitGTK 4.1, which most desktops have. The bypass engine itself only needs glibc 2.17, so it is never the limiting part. |
| Linux, older systems | **glibc 2.25+** — Ubuntu 18.04 and 20.04, Debian 10 and 11, RHEL 8 and 9, and 32-bit ARM (Raspberry Pi OS 32-bit) | The same app on Electron, as `...-Linux-Compat-...` (AppImage, .deb, .rpm, .pacman; ARM64 and 32-bit ARM AppImage, armhf .deb). A copy updates itself to the build above as soon as its system can run it. 32-bit ARM has everything but Advanced mode and Tor. |
| Old Linux | **glibc 2.17+** — CentOS/RHEL 7, Debian 9, Ubuntu 16.04 and their like (64-bit Intel/AMD) | The same app and engine on Electron 22, as `...-OldLinux-x86_64.AppImage`, `-OldLinux-amd64.deb` and `-OldLinux-x86_64.rpm`; it updates from its own feed. Advanced mode and Tor work there too. Debian 9 first needs a newer libgbm1 from stretch-backports (`apt install -t stretch-backports libgbm1`). On a server it runs on a virtual display (Xvfb), which the server script installs. |
| iPhone, iPad, Mac, Apple TV | **iOS 16**, **macOS 13**, **tvOS 17** or newer | The [App Store](https://apps.apple.com/app/id6830329471) (iPhone, iPad and Mac); an `.ipa` on the releases page for TrollStore or a paid developer account (not a free Apple ID) where the App Store is not an option ([details](#iphone-ipad-mac-and-apple-tv)). |
| Android | **Android 8** or newer (phones, tablets, Android TV and Google TV; ARM 64/32-bit, x86_64) | [Google Play](https://play.google.com/store/apps/details?id=me.codeshare.shroudly), or an APK from the releases page: the main APK runs on every device, 32-bit ARM phones included; the smaller *arm64* APK on 64-bit ARM phones only. It works as a VPN on the phone, so every app goes through Shroudly; no root needed. To keep another VPN app connected, Settings → Advanced → Mode → Proxy only. |
| Routers | **OpenWrt 19.07+**, Keenetic or ASUS Asuswrt-Merlin with Entware, or a Linux machine that is the network's gateway (a Raspberry Pi) | The engine alone, as one small static program per processor (MIPS, ARMv6 and later, x86), set up with one line; every device on the network then gets past the blocks. A modem the provider locked cannot run it ([details](#on-a-router)). |

Advanced mode needs administrator rights, and is available on Windows and Linux only.


### Languages

English, 中文, हिन्दी, Español, العربية, Русский, Português, Français, فارسی, Türkçe, বাংলা, اردو, Bahasa Indonesia, 日本語, Deutsch, Azərbaycanca, עברית, Tiếng Việt, Українська, Беларуская, Oʻzbekcha, Қазақша, Кыргызча, Türkmençe, Тоҷикӣ, پښتو, Kurdî (Kurmancî), မြန်မာ, ไทย, አማርኛ, Bahasa Melayu

The app opens in your system's language when it is one of these, and you can change it in Settings. Arabic, Persian, Urdu, Hebrew and Pashto are shown right to left. The Android app follows the phone's language, and from Android 13 on its own language can be chosen in the phone's settings. The iPhone and iPad app follows the device's language, and its own can be chosen in the system's settings for Shroudly.

---

## Install

These links always download the newest version (see [Releases](https://github.com/umutxyp/Shroudly/releases/latest) for notes and checksums):

| OS | Intel / AMD (x64) | ARM |
|----|-------------------|-----|
| **Windows 10 / 11** | [Installer (.exe)](https://shroudly.codeshare.me/dl/windows-x64) · 32-bit: [Installer (.exe)](https://shroudly.codeshare.me/dl/windows-ia32) | [Installer (.exe)](https://shroudly.codeshare.me/dl/windows-arm64) |
| **Windows 7 / 8 / 8.1** | [Installer for 32- and 64-bit (.exe)](https://shroudly.codeshare.me/dl/windows7) | |
| **macOS 12+** | [Intel Macs (.dmg)](https://shroudly.codeshare.me/dl/macos-x64) | [Apple Silicon, M1 or newer (.dmg)](https://shroudly.codeshare.me/dl/macos-arm64) |
| **macOS 13+, Mac App Store** | **[Mac App Store](https://apps.apple.com/app/id6830329471)** | **[Mac App Store](https://apps.apple.com/app/id6830329471)** |
| **Debian / Ubuntu / Mint** | [.deb](https://shroudly.codeshare.me/dl/linux-deb) | [.deb](https://shroudly.codeshare.me/dl/linux-arm64-deb) · [AppImage](https://shroudly.codeshare.me/dl/linux-arm64) |
| **Arch / Manjaro / EndeavourOS** | [.pacman](https://shroudly.codeshare.me/dl/linux-pacman) | [AppImage](https://shroudly.codeshare.me/dl/linux-arm64) |
| **Fedora / openSUSE / RHEL** | [.rpm](https://shroudly.codeshare.me/dl/linux-rpm) | [AppImage](https://shroudly.codeshare.me/dl/linux-arm64) |
| **Any Linux** (with WebKitGTK 4.1) | [AppImage](https://shroudly.codeshare.me/dl/linux-x64) | [AppImage](https://shroudly.codeshare.me/dl/linux-arm64) |
| **Older Linux** (Ubuntu 18.04/20.04, Debian 10/11, RHEL 8/9) | [AppImage](https://shroudly.codeshare.me/dl/linux-compat) · [.deb](https://shroudly.codeshare.me/dl/linux-compat-deb) · [.rpm](https://shroudly.codeshare.me/dl/linux-compat-rpm) · [.pacman](https://shroudly.codeshare.me/dl/linux-compat-pacman) | [AppImage](https://shroudly.codeshare.me/dl/linux-compat-arm64) |
| **Old Linux** (CentOS / RHEL 7, Debian 9, Ubuntu 16.04) | [AppImage](https://shroudly.codeshare.me/dl/oldlinux) · [.deb](https://shroudly.codeshare.me/dl/oldlinux-deb) · [.rpm](https://shroudly.codeshare.me/dl/oldlinux-rpm) | |
| **32-bit ARM Linux** (Raspberry Pi OS 32-bit, armhf) | | [AppImage](https://shroudly.codeshare.me/dl/linux-armv7l) · [.deb](https://shroudly.codeshare.me/dl/linux-armhf-deb) |
| **Android 8+, Android TV, Google TV** | **[Google Play](https://play.google.com/store/apps/details?id=me.codeshare.shroudly)** · [APK](https://shroudly.codeshare.me/dl/android) | **[Google Play](https://play.google.com/store/apps/details?id=me.codeshare.shroudly)** · [APK](https://shroudly.codeshare.me/dl/android) (one APK for every phone, tablet and TV) |
| **iPhone / iPad (iOS 16+)** | | **[App Store](https://apps.apple.com/app/id6830329471)** · [.ipa on the releases page](https://github.com/umutxyp/Shroudly/releases/latest) (TrollStore, or a paid developer account) |

- **Windows** — run the installer. On Windows 7, 8 or 8.1, use the Windows 7 and 8 installer (the Windows 10 one offers to download it).
- **macOS** — open the `.dmg` and drag `Shroudly.app` into Applications, or
  get it on the [Mac App Store](https://apps.apple.com/app/id6830329471) (macOS 13 or newer; a VPN on the Mac,
  updated by the App Store; not in China or Russia, where the `.dmg` is the way).
- **Debian / Ubuntu** — `sudo apt install ./Shroudly-*-Linux-amd64.deb`
- **Arch** — `sudo pacman -U Shroudly-*-Linux-x64.pacman`
- **Fedora / RHEL** — `sudo dnf install ./Shroudly-*-Linux-x86_64.rpm`
- **openSUSE** — `sudo zypper install ./Shroudly-*-Linux-x86_64.rpm`
- **AppImage** — `chmod +x Shroudly-*.AppImage` and run it (it uses the system's WebKitGTK 4.1;
  without it, `sudo apt install libwebkit2gtk-4.1-0` or take the Linux-Compat AppImage).
- **Older Linux** (glibc 2.25 to 2.34: Ubuntu 20.04, Debian 11, RHEL 8 and 9) — the same commands with the
  `...-Linux-Compat-...` files.
- **Android** — get it on [Google Play](https://play.google.com/store/apps/details?id=me.codeshare.shroudly) (updates come from Play), or
  download `Shroudly-…-Android.apk` on the phone and open it.
  Android asks once to allow installs from your browser; then tap the big
  button and allow the VPN request. Every app on the phone, Discord and games
  included, then goes through Shroudly. The app tells you when a newer version
  is out.
- **iPhone / iPad** — get it on the [App Store](https://apps.apple.com/app/id6830329471) (updates come from
  the App Store; not in China or Russia). Without the App Store: install
  `Shroudly-…-iOS.ipa` with TrollStore (iOS 16.0–16.6.1, 16.7 RC, 17.0), or
  sign it with a paid Apple developer account. A free Apple ID's signing
  (AltStore, SideStore, Sideloadly) removes the VPN permission, and the app
  then says so. Then tap **Start** and allow the VPN.

Every package is installed on its own system and its engine started before a
release is published (Arch, Fedora, openSUSE, Debian, Ubuntu 22.04 and 24.04,
the AppImages, Windows x64, ARM and 32-bit, the Windows 7 and 8 installer,
both macOS images, and the 32-bit ARM AppImage and .deb in a 32-bit ARM
Debian under QEMU); the app itself is started from the AppImages, both macOS
images and every Windows install.
The release is published only once all of its files are up.

After that Shroudly updates itself: it checks when it starts and every 30
minutes and downloads in the background. It restarts to install only while
nobody is using the computer (no keyboard or mouse for ten minutes, or the
screen locked), when Shroudly quits, or on Windows and Linux at the next start
before protection comes on: never in the middle of a download, a call or a
video going through it. While a Roblox game, Discord or a full-screen game or
film goes through Shroudly, it waits for those too, a few hours at most. You
can postpone it, or turn automatic installs off in Settings. Nothing is
downloaded by itself on a metered connection (a phone's hotspot, a mobile
modem, a network set as metered), and a release only a few hours old waits a
little when one was already downloaded that day: the button downloads it at
once. Linux packages ask for your password, and on Windows a copy installed
for everyone asks for an administrator's permission: those install only from
the button that says so. An AppImage is updated in place, under the same
name, so shortcuts and scripts that start it keep working. An update that
cannot be installed leaves Shroudly running as it was (or starts it again),
says why, and is not tried again by itself.

> **First install on Windows or macOS:** if Windows shows *"Windows protected
> your PC"*, click **More info → Run anyway**. If macOS will not open it, open
> it once, then **System Settings → Privacy & Security → Open Anyway** (on
> macOS 15 and later right-click → Open no longer offers that). This is needed
> only once. See the [code signing policy](#code-signing-policy).

No administrator or root rights are needed to run it; only the optional
[Advanced mode](#advanced-mode-stateful-dpi) asks for them, and on a Standard
macOS account, setting the system proxy (see [What is Shroudly?](#what-is-shroudly)).

### If your antivirus blocks Shroudly

Shroudly is not signed yet (see the [code signing policy](#code-signing-policy)),
and what it does, setting the system proxy and, in Advanced mode, loading the
WinDivert driver, looks to some antivirus programs like what malware does. If
yours quarantines Shroudly, stops its engine, blocks Advanced mode or stops the
setup:

1. Restore the files from your antivirus's quarantine, if it lists them.
2. Add two exceptions: the folder Shroudly is installed in,
   `%LOCALAPPDATA%\Programs\Shroudly`, and the setup file you downloaded.
3. Run the setup again. It installs over whatever is left, and puts back the
   system proxy and Roblox's links that a removed Shroudly could leave pointing
   at nothing.

- **Bitdefender:** *Protection → Antivirus → Open → Settings → Manage exceptions
  → Add an exception*. Enter the folder, switch on **Antivirus** and **Advanced
  Threat Defense**, and save; then the same for the setup file. Advanced Threat
  Defense is a protection of its own: turning off only the antivirus shield
  leaves it on, and it alone can stop the setup or the engine. If it will not
  take the folder, add each program to it one by one (*Protection → Advanced
  Threat Defense → Open → Settings → Manage exceptions*): the setup file,
  `Shroudly.exe` in that folder, and `shroudly-core.exe` and
  `shroudly-core-adv.exe` in its `resources\app.asar.unpacked\electron\tools\core\win32-x64`.
- **Kaspersky:** *Settings (the gear at the bottom) → Security settings →
  Exclusions and actions on object detection* (*Threats and exclusions* in older
  versions) *→ Manage exclusions → Add*. Browse to the folder, leave every
  protection component selected, set the rule to **Active** and add it; then the
  same for the setup file. Kaspersky has called Shroudly a "Generic" or "Greedy"
  Trojan: these are names its heuristics give programs that change network
  settings, not a known piece of malware. We send each such detection to
  Kaspersky's analysts as a false positive; you can help by opening the flagged
  file on the [Kaspersky Threat Intelligence Portal](https://opentip.kaspersky.com/)
  and choosing **Submit to reanalyze**.
- **Windows Security (Microsoft Defender):** *Virus & threat protection →
  Manage settings → Exclusions → Add or remove exclusions → Add an exclusion →
  Folder*, and *File* for the setup.

---

## Build from source

**Requirements:** Node.js 22.12+ (Electron 43's tooling needs it), plus a C compiler. Any of these works:
- a system compiler (`cc`/`clang`/`gcc`, or MSVC `cl` on Windows), **or**
- [`zig`](https://ziglang.org/) (`npm i -g zig` or `pip install ziglang`) — this also lets one machine cross-build every OS.

```bash
git clone https://github.com/umutxyp/Shroudly.git
cd Shroudly
npm install            # also compiles shroudly-core for your OS

# run in dev
npm run electron:dev

# package for your OS
npm run dist:win       # or dist:mac / dist:linux

# cross-build the engine for every OS/arch from one machine
npm run build:core:all

# optional: the privileged Advanced-mode engine
npm run build:core:advanced   # or build:core:advanced:all to cross-build
```

The desktop app as released is the Tauri build: the same app run by Node.js
under a small window shell (`tauri/`, Rust) that uses the system's web view.
It also needs [Rust](https://rustup.rs/) and [Go](https://go.dev/) (for the
Snowflake proxy, `snowflake-proxy/`); on Linux, WebKitGTK 4.1's development
files. The release workflow does exactly this
([tauri.yml](.github/workflows/tauri.yml)):

```bash
npm run build                                   # the interface
node scripts/build-snowflake.js                 # the Snowflake proxy for this computer
cargo build --release --manifest-path tauri/Cargo.toml
node scripts/tauri-stage.js --app dist-tauri/app --shell tauri/target/release/shroudly   # Node.js + the app beside the shell
npx electron-builder --linux deb --prepackaged dist-tauri/app -c electron-builder-tauri.js   # or --win nsis
# macOS: node scripts/tauri-stage.js && (cd tauri && npx @tauri-apps/cli build --bundles app) && bash scripts/mac-sign.sh <the .app>
```

Linux advanced builds need only a C compiler (or zig, to cross-build): the
packet queue is spoken over netlink, with the kernel's own headers. Windows
packages also need `npm run fetch:windivert`, which downloads the official
WinDivert release, verifies it and puts the driver next to
`shroudly-core-adv.exe`.

The Android app needs a JDK (17+) and the Android SDK with the NDK; the steps
are in [android/README.md](android/README.md):

```bash
node android/scripts/fetch-hev.js      # hev-socks5-tunnel at its pinned, verified release
cd android && ./gradlew assembleRelease   # builds the engine from core/ with the NDK as well
```

### Project layout

```
Shroudly/
  core/                       the engine - portable C, no dependencies
    src/
      platform.[ch]           OS abstraction (Winsock / BSD sockets, threads)
      proto.[ch]              TLS ClientHello + HTTP request parsing
      strategy.[ch]           desync strategy spec parser + presets
      desync.[ch]             applies a strategy to the first payload
      doh.[ch]                DNS resolver (local DoH forwarder + UDP fallback)
      probe.[ch]              per-host auto-probe
      engine.[ch]             SOCKS5/4/4a listener + relay (CONNECT and UDP ASSOCIATE)
      socksudp.[ch]           SOCKS5 UDP header parsing (Android: games, voice, DNS)
      rawscope.[ch]           Advanced mode: what it may touch (never the local network)
      raw_linux.[ch]          Advanced mode: NFQUEUE backend
      raw_windows.[ch]        Advanced mode: WinDivert backend
      udpdpi.[ch]             Advanced mode: QUIC/Discord-voice UDP classifiers + decoys
      supervise.[ch]          Advanced mode: stop / status-file handling
      watchdog.[ch]           --watchdog: has settings restored if the app is killed
      main.c                  CLI + control protocol (engine_main: also the Android app's in-process run)
    test/                     unit tests, sanitizer tests, fuzzers
  electron/
    main.js                   app shell, tray, IPC, auto-start
    engine-manager.js         spawns shroudly-core, parses JSON, restarts
    system-proxy.js           set/restore OS proxy (Win/mac/Linux), crash-safe
    restore-proxy.js          --restore-proxy: the login hook's and the watchdog's restore
    doh-forwarder.js          local DNS-over-HTTPS forwarder: routes, health, failover
    custom-dns.js             the user's own DNS server: DoH, DoT, TCP, UDP (Settings)
    winhttp.js                Windows' WinHTTP proxy: read, found gone, reset
    censor-fingerprints.js    known block-page / sinkhole addresses by country (OONI)
    diagnostics.js            what the log needs: OS, network, other VPNs, forged DNS
    discord-relay.js          Discord app mode: local relay for Discord's updater
    discord-app.js            Discord app mode: Discord's settings.json, restart
    app-proxy.js              Games and apps mode: local HTTPS proxy into the engine
    app-env.js                Games and apps mode: HTTPS_PROXY in the session, crash-safe
    roblox-app.js             Games and apps mode: finding and restarting Roblox
    watchdog.js               starts the engine's --watchdog and tells it what to look after
    updater.js                automatic updates from GitHub releases
    site-list.js              the automatic site list: fetch, check, keep
    data/sites.json           the site list as it was at release
    site-why.js               why a site stays shut: blocked here, down, or the country cut off
    advanced-mode.js          Advanced mode: elevation (UAC / pkexec) + lifecycle
    around-watch.js           programs around Shroudly that the network stops: Advanced mode for them
    main-i18n.js              tray + notification strings, read from locales/
    tools/core/<os>-<arch>/   built engine binaries (per platform)
  app/ components/ contexts/  Next.js + React UI
  android/                    the Android app: VpnService + hev-socks5-tunnel + the engine (see android/README.md)
  locales/<code>.json         every string, one file per language (31)
  scripts/build-core.js       native + cross compile
  scripts/build-core-advanced.js   Advanced-mode engine build
  scripts/core-version-info.js     product, company and version compiled into the Windows engines
  scripts/fetch-windivert.js       fetch + verify the WinDivert driver
  scripts/after-pack.js            stamp icon + version info into Shroudly.exe
  scripts/installer.nsh            Windows installer hooks (proxy reset, Discord, HTTPS_PROXY and Store app exemption clean-up; an old version's failed uninstaller never stops an install)
  scripts/site-list/               weekly site-list build: families, policy, OONI
  scripts/watch/                   daily watch: blocks in the news, services down, countries cut off; weekly digest of new techniques
  scripts/adblock-list/            weekly ad and tracker list build: sources, checks
  tests/net/                  network tests (fake censor, hostile servers, DNS, Discord, games and apps, site list, watchdog)
  tests/e2e/                  the real app driven end to end: window life cycle, memory per state
  tests/lab/                  Advanced mode on real packets: a filtering router (Linux), WinDivert (Windows); Store apps and loopback in an app container (Windows)
  server/stats/               shroudly.codeshare.me: the live count and the /dl download links
  release-notes/              notes published with each release
```

---

## Engine control protocol

`shroudly-core` is a standalone program. The UI drives it over stdin and reads
JSON on stdout, but you can run it directly too:

```bash
shroudly-core --port 10808 --strategy "split(sni)" --auto --doh
# then point any app at socks5://127.0.0.1:10808
```

Commands on stdin: `STATS`, `PROBE <host>`, `STOP`.
Strategy syntax: `tlsrec(sni+1)`, `split(sni)`, `disorder(sni)`, `oob(sni+1)`,
`split(sni_mid)`, `split(1),tlsrec(sni+1)`, and so on.
Other options: `--doh-port <port>` (use a local DoH forwarder), `--block-ip <addr>`
(refuse DNS answers pointing at a block page; repeatable), `--ipv6`,
`--auth-file <path>` (require a SOCKS5 username/password, read from a file),
`--fake-net <cidr>` (refuse addresses in a range at once).

Events on stdout, one JSON object per line: `ready`, `stats`, `bypass` (a site
needed a technique), `blocked` (nothing worked), `cut` (a site connected and was
then cut: `stall`, `reset` or `noreply`), `probe`, `error`, `stopped`.

---

## Testing

```bash
npm run test:core        # engine unit tests (protocol, strategies, desync)
npm run test:net         # network tests: the engine against a fake censor and
                         # hostile servers, encrypted DNS on blocked networks
                         # and against impostor resolvers, Discord app mode,
                         # games and apps mode (with the real Roblox installer
                         # on Windows CI), the block-page list, the Windows
                         # installer and uninstaller hooks, the engines'
                         # version info
cd core && make test-asan fuzz   # sanitizers and fuzzing
cd android && ./gradlew testDebugUnitTest lintDebug   # the Android app
android/scripts/emulator-smoke.sh   # the app on an Android emulator: VPN, DNS, TCP, UDP
```

The [Tests workflow](.github/workflows/test.yml) runs all of it on every push,
on Windows, Linux and macOS, x64 and ARM, and the engine tests a second time on
an AddressSanitizer/UBSan build. Advanced mode runs on real packets there too
(a filtering router in Linux network namespaces, and the WinDivert driver on
Windows), and the Android app is built, checked for 16 KB pages and run on an
Android emulator. The iPhone, iPad and Mac app is tested on an iOS simulator
and on macOS, built for devices, and packed as the `.ipa` and checked
(`apple/scripts/test.sh`, `apple/scripts/make-ipa.sh`). Help people in
censored countries runs end to end on every OS against stand-ins for Tor's
broker and relay, with a person using Tor in another window over real WebRTC;
the whitelist decoys run on real packets against a filter that lets only
allowed names through.

---

## Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io/),
certificate by [SignPath Foundation](https://signpath.org/).

- **What is signed:** the Windows installers (`Shroudly-<version>-Windows-x64-Setup.exe`,
  `-arm64-Setup.exe` and `-ia32-Setup.exe`). They are built from this repository by the
  [release workflow](.github/workflows/release.yml) and [its Tauri build](.github/workflows/tauri.yml)
  on GitHub's own runners and sent to SignPath from there; nothing built elsewhere
  is signed. Bundled third-party binaries (Node.js, the WinDivert driver) keep
  their own publishers' signatures. Microsoft Edge WebView2 is not carried: where
  it is missing, the installer downloads Microsoft's installer from Microsoft and
  runs it only once its Microsoft signature checks out.
- **Committers and reviewers:** [umutxyp](https://github.com/umutxyp). Changes from
  anyone else are reviewed before they are merged.
- **Approvers:** [umutxyp](https://github.com/umutxyp). Every release is approved by
  hand before it is signed.
- **Privacy:** see [Privacy](#privacy), which also links the privacy policies
  of the services Shroudly talks to. Shroudly sends nothing that identifies you to
  any server; the only things it contacts are listed there, and the one optional
  report, the anonymous live count (and its map), can be turned off in Settings.

The Android app (`Shroudly-<version>-Android.apk`) is signed with the project's
own key, the same for every version, so an update installs over the previous
one. Its certificate's SHA-256 is
`23:AC:01:4B:72:26:34:3B:74:C7:C9:C0:A4:FD:6F:1D:ED:97:51:8A:3B:FD:35:BC:DE:65:B6:C1:EC:A8:BD:76`;
the release workflow checks every APK against it before publishing.

macOS builds are not covered: Apple requires its own Developer ID for those.

---

## Privacy

This is Shroudly's privacy policy, for the desktop app, the Android app and
the app on the App Store. It is also published on the company's site, at
[codeshare.me/projects/shroudly/privacy](https://codeshare.me/projects/shroudly/privacy),
which the apps link under About and the App Store and Google Play link to. Shroudly is made by Codeshare
Technology Ltd; questions about privacy go to
[contact@codeshare.me](mailto:contact@codeshare.me).

Shroudly does not collect personal data; the only personal data that ever reaches us is a report you choose to send (below). These are the only things that contact servers:

- **Live user count** (`shroudly.codeshare.me`): only while protection is on,
  and only if *Count me in the live total* is left on (in Settings on the
  desktop and on Android), it sends a random id that is created fresh
  each time protection starts and never stored on the device: the request's
  body is `{"id":"<random id>","cc":"<country>"}`, with the two-letter code
  of the country the device is in, and nothing else (before 2.7.16, the id
  alone). It travels through the
  protected connection like everything else. The Android app sends the same
  request, headers included, as Shroudly on a Windows computer, so the server
  cannot tell a phone from a computer: both are counted in one total, the same
  way. The
  server only keeps those ids and when each was last seen, to count how many
  apps are online, and holds the country and city for the map (below) in
  memory. An id disappears when protection is stopped, when the app
  quits, or a few minutes after it stops pinging (a computer or phone that
  sleeps, too). No IP addresses or other details are logged: the server keeps
  no access log. It is reached through Cloudflare, which carries the
  connection and so knows the address it comes from; our program does not
  read or keep that address.
  The server code, with its service and web-server settings, is in
  [`server/stats`](https://github.com/umutxyp/Shroudly/blob/main/server/stats/server.js).
- **The map of where Shroudly is open** (from 2.7.16): the Protection screen
  shows, as a heat map, how many apps are open at this moment in each country
  and city. It is made from the live count above and from nothing else:
  - The country is the code the app sends. The city is the approximate one
    Cloudflare, which carries the connection, works out from it and passes
    on; our server reads the city's name and its rough position (rounded to
    a tenth of a degree, about 10 km), and does not read the address. A connection
    that comes out in another country (your own server) is put on no city.
  - From 2.7.18 the answer to your app's own count carries that same city back
    to it, so that your dot on your own map is on your city and not in the
    middle of the country. Only your app gets it, keeps it on your device for
    that dot, and does not take it while your own server is in between.
  - Country and city are held only in the server's memory, beside the random
    id, while the app is counted, and are gone with it: at once when
    protection is stopped or the app quits, and otherwise within minutes. They
    are never written to a disk or a log, and no history is kept.
  - What anyone can see is numbers: how many in a country, and in a city only
    when at least three are open there; fewer are counted on the country
    alone. There is no id, address, name, device, network or site on the map,
    and nothing that tells one person from another.
  - Because none of it is kept, there is no record of who used Shroudly or
    where that we could look up, sell or hand to anyone who asks.
  - The app reads the map through the protected connection, while protection
    is on and its window is open. *Count me in the live total* switched off
    stops both: nothing is sent, and no map of others is shown.
- **Update checks** (GitHub): the app downloads the release feed from
  `github.com/umutxyp/Shroudly` (the Android app asks GitHub's API for the
  latest release, when its window opens and now and then while protection is
  on, and says a new version once in a notification). Where GitHub cannot be
  reached, the desktop app asks for the same files at
  `shroudly.codeshare.me/dl`, a copy passed through from GitHub
  ([`server/stats`](server/stats/server.js)), and only through the protected
  connection while protection is on, never in the clear: a request to
  Shroudly's own site would show that the computer runs it. The APK from
  GitHub downloads a new version only when you tap **Download and install**,
  from GitHub or, where GitHub's file host is blocked, the same file from
  `shroudly.codeshare.me/dl`, the same way; it installs it only if it is
  signed with the same certificate as the installed app, and Android's own
  installer asks you first. The Android app installed or updated by Google
  Play makes no update check at all: Play updates it.
- **The site itself**, when you test a site in Settings, when the front page
  of a site you use keeps being cut off, and Roblox's once Roblox connects
  through Games and apps mode: one request for its front page, through the
  protected connection and the way an ordinary browser makes it, to see
  whether the site turns you away itself.
- **A site's own icon** (from 2.7.23): while a site whose logo the app does
  not carry is open and its name is on the screen, the app asks that site for
  its icon, as a browser does for the tab: `/favicon.ico`, else its front
  page and the icon named there. Through the protected connection, only names
  that are open at that moment, without cookies or a referrer, and no icon
  service or anyone else is asked. The icons are kept in memory while the app
  is open and never written to the device.
- **Whether Shroudly is on Google Play** (GitHub, Android only): at most
  twice a day (through the protected connection while protection is on,
  directly otherwise), the app downloads
  `raw.githubusercontent.com/umutxyp/Shroudly/main/stores.json`,
  a few bytes that say whether the Play Store listing is up and in which
  countries, so the app never sends anyone to a store page that is gone or
  not there for their country (which it takes from the SIM, the mobile
  network or the phone's language, on the phone; it is never sent). It
  sends nothing but the request itself.
- **The site list** (GitHub): about once a day, only while protection is on
  and through the protected connection, the app downloads
  [the published list](#the-automatic-site-list) from
  `raw.githubusercontent.com/umutxyp/Shroudly/site-list/sites.json`. It sends
  nothing but the request itself.
- **Why a site stays shut** (GitHub, or jsDelivr's copy of it): every six
  hours, and when a site stays shut and the file is older than half an hour,
  only while protection is on and through the protected connection, the app
  downloads `raw.githubusercontent.com/umutxyp/Shroudly/site-list/now.json`:
  what is blocked in every country, which services are down for everybody, and
  where the internet is being cut. It is always the whole file. Which site was
  tried, and in which country (the device's time zone says), is looked up on
  the device and told to nobody.
- **DNS lookups**, while DNS protection is on: names you visit are resolved
  over encrypted DNS by the resolvers listed under
  [Encrypted DNS routes](#encrypted-dns-routes), not by your provider; or, if
  you chose one in Settings (DNS server), by that server (and by the resolvers
  above while it does not answer, unless you ticked Only this server: then by
  that server alone). Only a name they have no public address
  for (an intranet, a VPN's own names, a hosts-file entry) is then asked of
  your system's DNS, so that it still opens. Your system's DNS is also asked
  about a site whose addresses from encrypted DNS got nowhere at all (every
  technique failed, or none of them answered): where the network's DNS gives
  another public address, such as a CDN's cache inside the country, that one
  is tried, and kept while it works. It is also asked about the name of a
  plain `http://` request (port 80), which names its site in plain text
  anyway: where its answer is a big CDN's copy (an alias into Akamai,
  CloudFront, Fastly and the like), the download goes to that copy, often
  inside your provider's network. Never with **Only this server**. In
  Advanced mode, the plain DNS questions of programs that ignore the proxy
  are answered the same way (see [Advanced mode](#advanced-mode-stateful-dpi)).
- **Discord's update servers**, only with Discord app mode on: the relay asks
  them on the Discord app's behalf, exactly what Discord would have asked.
- **Whether an app's service is blocked here** (the [autopilot](#autopilot)),
  only while protection is on and only for a service whose app is installed
  (Discord, Roblox), at most every six hours: the system's own DNS is asked for
  `discord.com` or `clientsettingscdn.roblox.com` and a TLS handshake is made
  with it directly, as the app itself does when it starts, and, if that fails,
  once more through the protected connection. No request is sent over it, and
  nothing about you.
- **Sites inside the country**, only when nothing outside answers while
  protection is on, and then at most once a minute: a TLS handshake (on
  Android, an HTTPS `HEAD` request) with a few large sites hosted inside their
  own countries, to tell a national shutdown from no internet at all.
- **Is this a Wi-Fi with a sign-in page?** (from 2.7.28, on the desktop),
  only while protection is on and nothing outside proves itself with its
  certificate: the small page your system itself keeps for this question is
  asked, without encryption as the system does it
  (`www.msftconnecttest.com`, `captive.apple.com` or
  `connectivitycheck.gstatic.com`). Nothing about you is in the request.
- **Check my connection** (from 2.7.28, on the desktop and Android), only when
  you press it: a few pings to your modem and to `1.1.1.1` and `8.8.8.8`, one
  question to the encrypted DNS resolvers (desktop, for a made-up name) and one
  to public STUN servers (Cloudflare, Google, Nextcloud), and a TLS handshake with `discord.com`,
  `www.roblox.com`, `www.youtube.com` and `www.instagram.com`, directly and,
  where that fails, through Shroudly. The result is shown to you and sent to
  nobody.
- **Consoles and TVs**, only while you have it on (desktop): the devices' DNS
  questions go to the encrypted DNS resolvers above, and a name asked for the
  first time is tried once (a TLS handshake) to see whether it is blocked
  here. What the devices open is not written down; the window lists the
  devices from memory.
- **Your own server**, only if you set one (Settings, *Your own server*):
  every site goes through it, so it sees which sites you open (not what you
  read on them, which stays encrypted). So do the DNS questions (since
  2.6.49, [#67](https://github.com/umutxyp/Shroudly/issues/67)): the
  encrypted DNS resolvers above, or your own DNS server (plain DNS then over
  TCP), are asked through it, so they see the server's address, never
  yours; while it is down, DNS waits for it rather than going out
  directly. Its link, password included, is kept
  in Shroudly's settings on this device and nowhere else. Testing it opens
  `cloudflare.com` through it once. While protection is on with a server set,
  Cloudflare's trace page (`cloudflare.com/cdn-cgi/trace`) is asked through
  it a few seconds after a start and then every ten minutes, to show which
  address sites see; the answer is shown, never logged or sent anywhere.
- **Your router**, only while *Share my connection* is on: asked over UPnP
  (on your local network) to forward one TCP port to this computer, renewed
  every half hour and taken away when sharing stops. The people you share
  with connect to this computer; Shroudly keeps no record of them or of what
  they open, only how many are connected at the moment, in memory.

- **Tor's Snowflake servers**, only while *Help people in censored
  countries* is on (on a computer; on phones and the Mac App Store app,
  *Help through this device*, below): its broker (`snowflake-broker.torproject.net`)
  is asked for someone to help about once a minute, its NAT probe once every
  two days (and on the Tauri build each time the proxy starts), and its relays (`snowflake.torproject.net`) carry what the people
  helped send. Those people connect to this computer over WebRTC, so they see
  its address, as a Tor bridge's; never anything else of it. Nothing is
  recorded of them; the window counts them, in memory.
- **The Tor network** (the last way out; on the desktop, on Android and in
  the Mac App Store app, not on iPhone, iPad or Apple TV), only once you
  allowed it (it is off until then), and only for a site no technique opened
  on your network, or a site or app you chose to send through Tor: Shroudly
  starts the Tor Project's own Tor, which reaches the Tor network through
  Snowflake, through Tor's bridges or through bridges you pasted under
  *Your own bridges* (while their switch is on). For an app you chose (from 2.7.23, not on Apple's
  stores), the system is asked on the device which app a connection belongs
  to, only while an app is chosen or that list is on the screen; the answer
  is neither kept nor sent. As always with Tor, the site sees a Tor exit's address,
  never yours, and no single Tor relay knows both who you are and what you
  open. The bridges the Tor Project gives out for your country are asked of
  `shroudly.codeshare.me/v1/bridges`, through the protected connection: the
  country comes from Cloudflare's view of the connection, and nothing about
  the asker is kept. On a computer, the Tor Project's files are downloaded
  the first time a site needs Tor, through the protected connection, from this
  repository's releases (`github.com/umutxyp/Shroudly/releases/download/tor-…`),
  its `tor-files` branch on `raw.githubusercontent.com`,
  `archive.torproject.org` or `dist.torproject.org`, and used only if their
  SHA-256 is the one pinned in the app.
- **An ODoH relay**, only if you chose *Oblivious DNS over HTTPS* as your DNS
  server (on the desktop): each question goes encrypted to the relay you typed
  (or, without one, `odoh-relay.edgecompute.app` or `ibksturm.synology.me`),
  which passes it on to the server you named. The relay sees your address but
  cannot read the question; the server reads the question but sees only the
  relay's address. The server's public key is fetched from it now and then
  (`/.well-known/odohconfigs`); that request holds no question.
- **A site on GitHub's CDN** (`www.python.org`, `pypi.org`, `www.fastly.com`
  or `www.ted.com`), only when GitHub does not answer for the site list or the
  ad list: the same request, through that site's connection. Nothing about you.

Games and apps mode contacts nothing of its own: it only carries what the
programs using it were going to send anyway.

**Reports you send** (*Something not working?*, under the main button, on
every Shroudly: computer, Android phone and TV, iPhone, iPad, Mac, Apple TV).
Only when you press **Send**, after the app shows what goes and you agree to
send it, log included; nothing is ever sent by itself. A report holds what
you write (50 to 1000 characters on what does not work; if you want, the site
or app, your internet provider, your country and an email or Telegram name
for an answer), the app's version, the system and its version, the device
model and the app's language, and the app's log with what the app shows
right now: the sites Shroudly did something to (a technique, Tor, your own
server) and how, and the connections of common apps (Discord, YouTube,
Instagram, WhatsApp, Telegram, games and the like) and whether Shroudly
touched them, but not the other sites you visit; whether protection is on
and working, what runs beside it and what Shroudly found about the network;
the engine's counters; and every setting's value, those you never changed
too (switches and choices only: your own server or DNS only as set or not,
your lists only as how many entries; never a server's link, an address, a
password, messages or what you read or type on a site). It goes to `codeshare.me` (Codeshare's
server), through the protected connection while protection is on, which
checks it and hands it to our own mail server, which emails it to Shroudly's
developer and nothing else. It is never written to disk or a database on our
servers and is not logged; only its reference number is. Cloudflare, which
carries the site, says which country the request came from, and the internet
provider the address belongs to (its network number and name) is looked up
through Team Cymru's public IP-to-ASN service; both go into the email, the
address itself does not. The email stays in the developer's mailbox until the
developer deletes it, and is used only to fix what you reported or add what
is missing. Each report gets a random reference number
(`SR-XXXX-XXXX-XXXX`) to quote if you write to us; the app keeps the numbers
you sent, with their dates, on your device only, for 60 days. One report an
hour and three a day from a device; to stop floods, the server keeps, in
memory only and for a day at most, a keyed hash of the address requests came
from and when (never the address, and nothing survives a restart). To have a
report deleted, write to [contact@codeshare.me](mailto:contact@codeshare.me)
with its reference number.

Which technique opened which blocked site is remembered on this computer
only (in Shroudly's settings file, for 30 days at most), so the next start
does not have to search again. From 2.7.28 it is kept for each network apart,
on phones too. A network is told by its router (on a phone also by the mobile
operator, where the system says it without a permission), and only a hash of
that, salted on the device, is kept: no network's name or address. Nothing of
it is sent anywhere.

**On Android** the app is a local VPN (Android's VpnService): the tunnel ends
in the app's own engine on the phone, and no traffic goes through a server of
ours; apps' connections leave the phone as they would without Shroudly, only
reshaped (their contents are not read or changed), and stay encrypted by the
apps themselves. The Android app downloads no site list. It contacts only:
the live user count above, exactly as the desktop does (only while protection
is on, through the engine, and not at all with *Count me in the live total*
switched off in Settings); the file about why a site stays shut, as above; the encrypted DNS resolvers above (or the DNS
server you chose in Settings), while protection is on; GitHub for update checks, only in the APK from GitHub (not when Google
Play installed or updates it); the ad list above, only in the APK from GitHub
and only with *Block ads and trackers* on; Tor's Snowflake servers as above,
only with *Help through this device* on (Settings), and only while protection
is on and the phone is charging on Wi-Fi; the Tor network as above, only
once you allowed it (Tor is part of the app, so nothing is downloaded for it;
the Lite APK has no Tor); a site you have open, for its icon, as above; and,
to find what opens a blocked
site, that same site (a few TLS handshakes, nothing about you). What worked for which
site is kept in the app's private storage on the phone for 30 days at most,
is never backed up or copied to another device, and is deleted with the app.
There are no accounts, no analytics beyond the anonymous live count, no ads
and no crash reports.

**On iPhone, iPad, Mac and Apple TV** (the App Store app) the app is a VPN
on the device (a packet tunnel): the tunnel ends in the app's own engine on
the device, and no traffic goes through a server of ours. It checks for no
updates (the App Store updates it). It contacts only: the live user count
above, exactly as the desktop does (only while protection is on, through the
engine, and not at all with *Count me in the live total* switched off in
Settings; never on iOS 16 or macOS 13, which cannot send it through the
engine); the file about why a site stays shut, as above, while the app is
open; the encrypted DNS resolvers above, or the DNS server you chose in
Settings, while protection is on; the ad list
(`raw.githubusercontent.com/umutxyp/Shroudly/site-list/adblock-compact.txt`),
about once a week through the engine, only with *Block ads and trackers* on;
Tor's Snowflake servers as above, only with *Help through this device* on
(About), and only while the app is open on iPhone and iPad or running on a
Mac; a site you have open, for its icon, as above; to find what opens a blocked site, that same site (a few TLS
handshakes, nothing about you); while the app is open and protection is on,
an HTTPS request to 1.1.1.1, 8.8.8.8 and 9.9.9.9 at most once a minute, and
only when none answers, the same sites inside the country as above;
`raw.githubusercontent.com/umutxyp/Shroudly/main/stores.json` at most twice
a day, only to know whether its App Store page is up before it asks for a
rating (nothing but the request); and your own server if you set one,
through which it asks Cloudflare's trace page which address sites see, as
above; and on the Mac, the Tor network as above, only once you allowed it
(Tor is part of the Mac app). What worked for which site stays on the device. The settings, the
widgets' on or off, the card asking for help and the version last seen are
kept in the app's own storage on the device.

**On a server** (`shroudly --help-others`, [On a server](#on-a-server)):
Tor's Snowflake broker, its NAT probe and its relays, as for *Help people in
censored countries* above, and nothing else; the install script asks GitHub
for the newest release once a week.

**On a router** ([On a router](#on-a-router)): the installer downloads the
router's build and its checksums from GitHub, or from
`shroudly.codeshare.me/dl` where GitHub is blocked; the router's own package
manager fetches the kernel parts it needs from its usual package server; and,
to test the network before and after, it opens `www.cloudflare.com`,
`www.google.com` and a few sites networks often block (`discord.com`,
`www.roblox.com`, `x.com`, `www.instagram.com`, `rutracker.org`,
`www.wattpad.com`). On OpenWrt it sets up encrypted DNS (https-dns-proxy,
Cloudflare and Google over HTTPS), which the router's lookups then go to.
The engine on the router contacts nothing itself and sends nothing about the
devices behind it; it only reshapes the start of their connections.

The privacy policies of the services involved:
[GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement)
(updates, the site list),
[Discord](https://discord.com/privacy) (Discord app mode, the autopilot's check),
[Roblox](https://www.roblox.com/info/privacy) (the autopilot's check),
[Cloudflare](https://www.cloudflare.com/privacypolicy/) (the live count's tunnel, and codeshare.me, which takes reports),
[Amazon SES](https://aws.amazon.com/privacy/) (which carries our mail, a report's email included),
[Google](https://policies.google.com/privacy) (Gmail, where the developer's mailbox is),
[Team Cymru](https://www.team-cymru.com/privacy) (which internet provider a report came from),
[the Tor Project](https://www.torproject.org/about/privacy_policy/) (Tor, Snowflake, the bridges),
and the encrypted DNS resolvers:
[Cloudflare 1.1.1.1](https://developers.cloudflare.com/1.1.1.1/privacy/public-dns-resolver/),
[Google Public DNS](https://developers.google.com/speed/public-dns/privacy),
[Quad9](https://quad9.net/privacy/policy/),
[AdGuard DNS](https://adguard-dns.io/en/privacy.html),
[OpenDNS (Cisco)](https://www.cisco.com/c/en/us/about/legal/privacy-full.html),
[DNS.SB](https://dns.sb/privacy/) and
[Mullvad](https://mullvad.net/en/help/privacy-policy).

---

## Legal & responsible use

Shroudly exists to help people reach the free and open internet where it is
unjustly censored. You are solely responsible for complying with the laws that
apply to you. Do not use it to attack systems or to access things you are not
entitled to.

---

## Follow Shroudly

News about blocks, new versions and ways through, first. Following and sharing is how Shroudly reaches the people who need it, and it costs nothing. The app has the same links in its own **Follow** tab, on computers, phones, tablets and TVs.

- **Umut Bayraktar**, Shroudly's developer, where news, new versions and urgent notices are posted first: [Instagram](https://instagram.com/umutxyp) · [YouTube](https://youtube.com/@umutxyp) · [TikTok](https://tiktok.com/@umutxyp) · [X](https://x.com/devbayraktar) · [GitHub](https://github.com/umutxyp) · [LinkedIn](https://linkedin.com/in/umutxyp) · [Facebook](https://facebook.com/umutxyp)
- **Codeshare**, who make Shroudly: [Instagram](https://instagram.com/codeshareme) · [X](https://x.com/codeshareme) · [Discord](https://discord.gg/BhdgVfsFVC) · [LinkedIn](https://www.linkedin.com/company/codeshareme) · [Facebook](https://www.facebook.com/codeshareme) · [GitHub](https://github.com/codeshareme) · [codeshare.me](https://codeshare.me)

## Support Shroudly

Shroudly is free, with no ads and no tracking, and it will stay that way. Donations pay for its servers, code signing and the work of keeping up with new blocks. We share what comes in and what it is spent on.

<a href="https://www.paypal.com/donate?campaign_id=BV7WTVT9VJQQ6"><img src="https://www.paypalobjects.com/en_US/i/btn/btn_donate_LG.gif" alt="Donate with PayPal" /></a>

<img src="public/donate/paypal-qr.png" alt="PayPal donation QR code" width="128" />

Or scan the code with your phone's camera.

## License

MIT — see [LICENSE](LICENSE).

## Credits

- [Tauri](https://tauri.app/) and [Node.js](https://nodejs.org/) (the desktop app), [Electron](https://www.electronjs.org/) (the builds for Windows 7/8 and older Linux), [Next.js](https://nextjs.org/), [Tailwind CSS](https://tailwindcss.com/)
- The Tor Project's [Snowflake](https://gitlab.torproject.org/tpo/anti-censorship/pluggable-transports/snowflake) proxy library (BSD-3-Clause), behind *Help people in censored countries* on the desktop.
- Desync techniques inspired by the research behind `goodbyeDPI` and `zapret` — reimplemented independently in `shroudly-core`.
- Censorship fingerprints from [OONI](https://ooni.org/)'s open [blocking-fingerprints](https://github.com/ooni/blocking-fingerprints) data.
- [hev-socks5-tunnel](https://github.com/heiher/hev-socks5-tunnel) (MIT) carries the Android app's VPN traffic to the engine; [WinDivert](https://github.com/basil00/WinDivert) (LGPL) is Advanced mode's packet driver on Windows.

---

<div align="center">

**Shroudly — Unseen. Unstoppable.**

*A Codeshare Technology Ltd product*

</div>
