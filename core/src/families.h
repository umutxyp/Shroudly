/* Written by scripts/gen-families.js from scripts/site-list/families.json: not by hand. */
#ifndef SHROUDLY_FAMILIES_H
#define SHROUDLY_FAMILIES_H

#include <stddef.h>

/* What the services' sign-ins ask with. */
static const char *const FAMILY_CAPTCHA[] = {
  "hcaptcha.com", "arkoselabs.com", "funcaptcha.com", "recaptcha.net", "challenges.cloudflare.com",
  "px-cloud.net", "captcha-delivery.com", "datadome.co", "awswaf.com", NULL
};

static const char *const FAMILY_ROBLOX[] = {
  "roblox.com", "rbxcdn.com", "rbxinfra.net", "rbx.com", "rblx.org", "blox.com", "rbxcdn.net",
  "robloxcdn.com", "simulprod.com", "withpersona.com", "rbxtrk.com", "robloxlabs.com", "guilded.gg",
  "rblx.com", "rblx.co", "rbxlabs.com", NULL
};
static const char *const FAMILY_DISCORD[] = {
  "discord.com", "discord.gg", "discordapp.com", "discordapp.net", "discord.media",
  "discordsays.com", "discord.co", "discord.app", "dis.gd", "discord.new", "discord.gift",
  "discord.gifts", "discordstatus.com", "discord.tools", "discordcdn.com", "discord.store",
  "discord.dev", "discord.design", "discordmerch.com", "discordactivities.com",
  "discord-activities.com", "discordpartygames.com", "discordsez.com",
  "discord-attachments-uploads-prd.storage.googleapis.com", "klipy.com", "tenor.com", "giphy.com", NULL
};
static const char *const FAMILY_X[] = {
  "x.com", "twitter.com", "twimg.com", "t.co", "twttr.com", "twitter.biz", "twitterstat.us",
  "cms-twdigitalassets.com", "pscp.tv", "periscope.tv", "ads-twitter.com", "grok.com",
  "xcancel.com", "tweetdeck.com", "twttr.net", "twtrdns.net", NULL
};
static const char *const FAMILY_META[] = {
  "facebook.com", "fbcdn.net", "facebook.net", "fbsbx.com", "fb.com", "fb.me", "fb.watch", "m.me",
  "messenger.com", "msngr.com", "fbmessenger.com", "meta.com", "tfbnw.net", "instagram.com",
  "cdninstagram.com", "ig.me", "igcdn.com", "igsonar.com", "threads.com", "threads.net",
  "whatsapp.com", "whatsapp.net", "wa.me", "whatsapp.org", "fb.gg", "meta.ai", "oculus.com",
  "oculuscdn.com", "instagr.am", NULL
};
static const char *const FAMILY_TIKTOK[] = {
  "tiktok.com", "tiktokcdn.com", "tiktokv.com", "ttwstatic.com", "ibyteimg.com", "byteoversea.com",
  "tiktokcdn-us.com", "tiktokv.us", "tiktokw.us", "tiktokcdn-eu.com", "tiktokv.eu", "tiktokw.eu",
  "muscdn.com", "musical.ly", "tiktokd.net", "tiktokd.org", "ttlivecdn.com", "ibytedtos.com",
  "p16-tiktokcdn-com.akamaized.net", "tiktokeu-cdn.com", "tiktokrow-cdn.com", "ttcdn-us.com",
  "tiktok-row.net", "tiktokminis.us", "tiktok-minis.com", "tik-tokapi.com", "tiktokshop.com",
  "tiktokglobalshopv.com", "tiktokstaticb.com", "tiktokvapp.com", "ttoverseaus.net", NULL
};
static const char *const FAMILY_YOUTUBE[] = {
  "youtube.com", "youtu.be", "googlevideo.com", "ytimg.com", "ggpht.com", "youtube-nocookie.com",
  "yt.be", "youtubekids.com", "yt3.googleusercontent.com", "jnn-pa.googleapis.com",
  "youtubei.googleapis.com", "youtubei-att.googleapis.com", "youtubeembeddedplayer.googleapis.com",
  "youtube.googleapis.com", NULL
};
static const char *const FAMILY_TWITCH[] = {
  "twitch.tv", "ttvnw.net", "jtvnw.net", "live-video.net", "ext-twitch.tv", "twitchcdn.net",
  "twitchsvc.net", NULL
};
static const char *const FAMILY_KICK[] = {
  "kick.com", "live-video.net", "kickcommunity.com", "fpnpmcdn.net", NULL
};
static const char *const FAMILY_TELEGRAM[] = {
  "telegram.org", "t.me", "telegram.me", "telesco.pe", "cdn-telegram.org", "telegra.ph",
  "tdesktop.com", "telegram.dog", "graph.org", "fragment.com", "tg.dev", "tx.me", "comments.app",
  "contest.com", "quiz.directory", "telegram.space", "telega.one", "usercontent.dev", NULL
};
static const char *const FAMILY_SIGNAL[] = {
  "signal.org", "signalcaptchas.org", "signal.art", "signal.me", "signal.group", "signal.link",
  "whispersystems.org", "signalusers.org", "signal.tube", NULL
};
static const char *const FAMILY_VIBER[] = {
  "viber.com", "viber.co", "viber.me", "vbcdn.com", "vbcdn.net", NULL
};
static const char *const FAMILY_LINE[] = {
  "line.me", "line-scdn.net", "line-apps.com", "line-cdn.net", "lin.ee", "line.naver.jp",
  "linecorp.com", "line.biz", NULL
};
static const char *const FAMILY_SNAPCHAT[] = {
  "snapchat.com", "sc-cdn.net", "sc-corp.net", "snap.com", "sc-static.net", "snapkit.co",
  "bitmoji.com", "sc-gw.com", NULL
};
static const char *const FAMILY_REDDIT[] = {
  "reddit.com", "redd.it", "redditstatic.com", "redditmedia.com", "redditspace.com",
  "redditstatus.com", "redditmail.com", "reddithelp.com", "redditinc.com", "reddituploads.com", NULL
};
static const char *const FAMILY_LINKEDIN[] = {
  "linkedin.com", "licdn.com", "lnkd.in", "protechts.net", "linkedin-ei.com", NULL
};
static const char *const FAMILY_PINTEREST[] = {
  "pinterest.com", "pinimg.com", "pin.it", NULL
};
static const char *const FAMILY_TUMBLR[] = {
  "tumblr.com", "tmblr.co", NULL
};
static const char *const FAMILY_WIKIPEDIA[] = {
  "wikipedia.org", "wikimedia.org", "wikidata.org", "wiktionary.org", "wikiquote.org",
  "wikibooks.org", "wikisource.org", "wikinews.org", "wikiversity.org", "wikivoyage.org",
  "mediawiki.org", "wikifunctions.org", "wikimediafoundation.org", "wmfusercontent.org", "w.wiki",
  "toolforge.org", "wmcloud.org", "wmflabs.org", NULL
};
static const char *const FAMILY_SOUNDCLOUD[] = {
  "soundcloud.com", "sndcdn.com", "soundcloud.cloud", "datado.me", "gate.sc", NULL
};
static const char *const FAMILY_SPOTIFY[] = {
  "spotify.com", "scdn.co", "spotifycdn.com", "pscdn.co", "spotifycdn.net", "spoti.fi",
  "spotify.link", "audio-ak-spotify-com.akamaized.net", "audio4-ak-spotify-com.akamaized.net",
  "byspotify.com", "spotifycodes.com", NULL
};
static const char *const FAMILY_STEAM[] = {
  "steampowered.com", "steamcommunity.com", "steamgames.com", "steamusercontent.com",
  "steamcontent.com", "steamstatic.com", "steamserver.net", "steam-chat.com", "s.team", "steam.tv",
  "valvesoftware.com", "steamcdn-a.akamaihd.net", "steamcommunity-a.akamaihd.net",
  "steamstore-a.akamaihd.net", "steamuserimages-a.akamaihd.net", "steamusercontent-a.akamaihd.net",
  "steampipe.akamaized.net", "steamdeck.com", "steamos.cloud", "steamconnecttest.com", "dota2.com",
  "steambroadcast.akamaized.net", "steamvideo-a.akamaihd.net", "steammobile.akamaized.net",
  "steampipe-partner.akamaized.net", NULL
};
static const char *const FAMILY_EPIC[] = {
  "epicgames.com", "epicgames.dev", "unrealengine.com", "fortnite.com", "easyanticheat.net",
  "eac-cdn.com", "egdownload.fastly-edge.com", "epicgames-download1.akamaized.net",
  "epicgamescdn.com", "fab.com", "quixel.com", "twinmotion.com", NULL
};
static const char *const FAMILY_RIOT[] = {
  "riotgames.com", "leagueoflegends.com", "playvalorant.com", "rgpub.io", "riotcdn.net", "pvp.net",
  "lolstatic.com", "lolesports.com", "lolstatic-a.akamaihd.net", "riotcdn.com",
  "lolusercontent.com", "rdatasrv.net", "playruneterra.com", "riotesports.com",
  "valorantesports.com", NULL
};

static const struct { const char *const *names; int captcha; } FAMILIES[] = {
  { FAMILY_ROBLOX, 1 },
  { FAMILY_DISCORD, 1 },
  { FAMILY_X, 1 },
  { FAMILY_META, 0 },
  { FAMILY_TIKTOK, 0 },
  { FAMILY_YOUTUBE, 0 },
  { FAMILY_TWITCH, 0 },
  { FAMILY_KICK, 0 },
  { FAMILY_TELEGRAM, 0 },
  { FAMILY_SIGNAL, 1 },
  { FAMILY_VIBER, 0 },
  { FAMILY_LINE, 0 },
  { FAMILY_SNAPCHAT, 1 },
  { FAMILY_REDDIT, 0 },
  { FAMILY_LINKEDIN, 1 },
  { FAMILY_PINTEREST, 1 },
  { FAMILY_TUMBLR, 0 },
  { FAMILY_WIKIPEDIA, 0 },
  { FAMILY_SOUNDCLOUD, 1 },
  { FAMILY_SPOTIFY, 0 },
  { FAMILY_STEAM, 0 },
  { FAMILY_EPIC, 1 },
  { FAMILY_RIOT, 1 },
};
#define FAMILIES_N ((int)(sizeof(FAMILIES) / sizeof(FAMILIES[0])))

#endif
