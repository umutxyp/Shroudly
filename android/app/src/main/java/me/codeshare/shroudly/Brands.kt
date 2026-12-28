package me.codeshare.shroudly

/* The services' own logos. Written by scripts/gen-brands.js from components/brands.json
 * and components/brand-sites.json. */
object Brands {
    fun icon(name: String): Int = when (name) {
        "Instagram" -> R.drawable.brand_instagram
        "YouTube" -> R.drawable.brand_youtube
        "TikTok" -> R.drawable.brand_tiktok
        "X" -> R.drawable.brand_x
        "Telegram" -> R.drawable.brand_telegram
        "GitHub" -> R.drawable.brand_github
        "LinkedIn" -> R.drawable.brand_linkedin
        "Facebook" -> R.drawable.brand_facebook
        "Discord" -> R.drawable.brand_discord
        "Roblox" -> R.drawable.brand_roblox
        "WhatsApp" -> R.drawable.brand_whatsapp
        "Signal" -> R.drawable.brand_signal
        "Wikipedia" -> R.drawable.brand_wikipedia
        "Reddit" -> R.drawable.brand_reddit
        "Twitch" -> R.drawable.brand_twitch
        "Spotify" -> R.drawable.brand_spotify
        "SoundCloud" -> R.drawable.brand_soundcloud
        "Imgur" -> R.drawable.brand_imgur
        "Steam" -> R.drawable.brand_steam
        "EpicGames" -> R.drawable.brand_epicgames
        "RiotGames" -> R.drawable.brand_riotgames
        "EA" -> R.drawable.brand_ea
        "Ubisoft" -> R.drawable.brand_ubisoft
        "PlayStation" -> R.drawable.brand_playstation
        "Pinterest" -> R.drawable.brand_pinterest
        "Medium" -> R.drawable.brand_medium
        "Netflix" -> R.drawable.brand_netflix
        "Viber" -> R.drawable.brand_viber
        "VK" -> R.drawable.brand_vk
        "Threads" -> R.drawable.brand_threads
        "Patreon" -> R.drawable.brand_patreon
        "Notion" -> R.drawable.brand_notion
        "Quora" -> R.drawable.brand_quora
        "DuckDuckGo" -> R.drawable.brand_duckduckgo
        "Wattpad" -> R.drawable.brand_wattpad
        "Cloudflare" -> R.drawable.brand_cloudflare
        "Claude" -> R.drawable.brand_claude
        "Kick" -> R.drawable.brand_kick
        "Vimeo" -> R.drawable.brand_vimeo
        "Bluesky" -> R.drawable.brand_bluesky
        "Tumblr" -> R.drawable.brand_tumblr
        "RockstarGames" -> R.drawable.brand_rockstargames
        "Dropbox" -> R.drawable.brand_dropbox
        "Zoom" -> R.drawable.brand_zoom
        "OpenAI" -> R.drawable.brand_openai
        "Google" -> R.drawable.brand_google
        "Microsoft" -> R.drawable.brand_microsoft
        "codeshare.me" -> R.drawable.brand_codeshare
        else -> 0
    }

    private val SITES = mapOf(
        "discord.com" to "Discord", "discordapp.com" to "Discord", "discordapp.net" to "Discord", "discord.gg" to "Discord", "discord.gift" to "Discord", "discord.dev" to "Discord", "discord.media" to "Discord", "discordcdn.com" to "Discord",
        "roblox.com" to "Roblox", "rbxcdn.com" to "Roblox", "rbx.com" to "Roblox",
        "x.com" to "X", "twitter.com" to "X", "twimg.com" to "X", "t.co" to "X",
        "instagram.com" to "Instagram", "cdninstagram.com" to "Instagram",
        "facebook.com" to "Facebook", "facebook.net" to "Facebook", "fbcdn.net" to "Facebook", "fbsbx.com" to "Facebook", "fb.com" to "Facebook", "messenger.com" to "Facebook",
        "youtube.com" to "YouTube", "youtube-nocookie.com" to "YouTube", "youtu.be" to "YouTube", "googlevideo.com" to "YouTube", "ytimg.com" to "YouTube", "youtubei.googleapis.com" to "YouTube", "youtube.googleapis.com" to "YouTube",
        "tiktok.com" to "TikTok", "tiktokcdn.com" to "TikTok", "tiktokcdn-us.com" to "TikTok", "tiktokcdn-eu.com" to "TikTok", "tiktokv.com" to "TikTok", "ttwstatic.com" to "TikTok",
        "telegram.org" to "Telegram", "telegram.me" to "Telegram", "t.me" to "Telegram", "telegra.ph" to "Telegram", "telesco.pe" to "Telegram", "tdesktop.com" to "Telegram",
        "whatsapp.com" to "WhatsApp", "whatsapp.net" to "WhatsApp", "wa.me" to "WhatsApp",
        "signal.org" to "Signal", "whispersystems.org" to "Signal", "signal.me" to "Signal",
        "github.com" to "GitHub", "githubusercontent.com" to "GitHub", "githubassets.com" to "GitHub", "github.io" to "GitHub",
        "linkedin.com" to "LinkedIn", "licdn.com" to "LinkedIn", "lnkd.in" to "LinkedIn",
        "wikipedia.org" to "Wikipedia", "wikimedia.org" to "Wikipedia",
        "reddit.com" to "Reddit", "redd.it" to "Reddit", "redditmedia.com" to "Reddit", "redditstatic.com" to "Reddit",
        "twitch.tv" to "Twitch", "ttvnw.net" to "Twitch", "jtvnw.net" to "Twitch", "twitchcdn.net" to "Twitch",
        "kick.com" to "Kick",
        "spotify.com" to "Spotify", "scdn.co" to "Spotify", "spotifycdn.com" to "Spotify",
        "soundcloud.com" to "SoundCloud", "sndcdn.com" to "SoundCloud",
        "imgur.com" to "Imgur",
        "steampowered.com" to "Steam", "steamcommunity.com" to "Steam", "steamstatic.com" to "Steam", "steamcontent.com" to "Steam", "steamserver.net" to "Steam", "steam-chat.com" to "Steam", "steamusercontent.com" to "Steam",
        "epicgames.com" to "EpicGames", "epicgames.dev" to "EpicGames", "fortnite.com" to "EpicGames",
        "riotgames.com" to "RiotGames", "riotcdn.net" to "RiotGames", "leagueoflegends.com" to "RiotGames", "playvalorant.com" to "RiotGames", "pvp.net" to "RiotGames",
        "ea.com" to "EA", "origin.com" to "EA",
        "ubisoft.com" to "Ubisoft", "ubi.com" to "Ubisoft",
        "rockstargames.com" to "RockstarGames",
        "playstation.com" to "PlayStation", "playstation.net" to "PlayStation",
        "pinterest.com" to "Pinterest", "pinimg.com" to "Pinterest",
        "medium.com" to "Medium",
        "netflix.com" to "Netflix", "nflxvideo.net" to "Netflix", "nflximg.net" to "Netflix", "nflxext.com" to "Netflix", "nflxso.net" to "Netflix",
        "vimeo.com" to "Vimeo", "vimeocdn.com" to "Vimeo",
        "viber.com" to "Viber",
        "vk.com" to "VK", "vk.ru" to "VK", "userapi.com" to "VK",
        "threads.net" to "Threads", "threads.com" to "Threads",
        "bsky.app" to "Bluesky", "bsky.social" to "Bluesky",
        "tumblr.com" to "Tumblr",
        "patreon.com" to "Patreon", "patreonusercontent.com" to "Patreon",
        "notion.so" to "Notion", "notion.com" to "Notion",
        "quora.com" to "Quora",
        "wattpad.com" to "Wattpad",
        "duckduckgo.com" to "DuckDuckGo",
        "dropbox.com" to "Dropbox", "dropboxusercontent.com" to "Dropbox",
        "zoom.us" to "Zoom", "zoom.com" to "Zoom",
        "cloudflare.com" to "Cloudflare", "cloudflare-dns.com" to "Cloudflare",
        "openai.com" to "OpenAI", "chatgpt.com" to "OpenAI", "oaistatic.com" to "OpenAI", "oaiusercontent.com" to "OpenAI",
        "claude.ai" to "Claude",
        "google.com" to "Google", "google.com.tr" to "Google", "google.ru" to "Google", "google.de" to "Google", "googleapis.com" to "Google", "gstatic.com" to "Google", "googleusercontent.com" to "Google", "ggpht.com" to "Google", "gvt1.com" to "Google",
        "microsoft.com" to "Microsoft", "microsoftonline.com" to "Microsoft", "live.com" to "Microsoft", "office.com" to "Microsoft", "office365.com" to "Microsoft", "outlook.com" to "Microsoft", "windowsupdate.com" to "Microsoft", "windows.com" to "Microsoft", "bing.com" to "Microsoft",
        "codeshare.me" to "codeshare.me",
    )

    /* Whose site it is, its parts from the left dropped one by one; 0: nobody's here. */
    fun site(host: String): Int {
        var h = host.lowercase().trimEnd('.')
        while (h.isNotEmpty()) {
            SITES[h]?.let { return icon(it) }
            h = h.substringAfter('.', "")
        }
        return 0
    }

    /* The first of them a line of the log names; 0: none. */
    fun named(line: String): Int {
        for (m in NAME.findAll(line)) site(m.value).let { if (it != 0) return it }
        return 0
    }
    private val NAME = Regex("[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+")
}
