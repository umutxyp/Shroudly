import Foundation

/* The services' own logos. Written by scripts/gen-brands.js from components/brands.json
 * and components/brand-sites.json. */
enum Brands {
    static func image(_ name: String) -> String { "Brand-\(name == "codeshare.me" ? "codeshare" : name)" }

    private static let sites: [String: String] = [
        "discord.com": "Discord", "discordapp.com": "Discord", "discordapp.net": "Discord", "discord.gg": "Discord", "discord.gift": "Discord", "discord.dev": "Discord", "discord.media": "Discord", "discordcdn.com": "Discord",
        "roblox.com": "Roblox", "rbxcdn.com": "Roblox", "rbx.com": "Roblox",
        "x.com": "X", "twitter.com": "X", "twimg.com": "X", "t.co": "X",
        "instagram.com": "Instagram", "cdninstagram.com": "Instagram",
        "facebook.com": "Facebook", "facebook.net": "Facebook", "fbcdn.net": "Facebook", "fbsbx.com": "Facebook", "fb.com": "Facebook", "messenger.com": "Facebook",
        "youtube.com": "YouTube", "youtube-nocookie.com": "YouTube", "youtu.be": "YouTube", "googlevideo.com": "YouTube", "ytimg.com": "YouTube", "youtubei.googleapis.com": "YouTube", "youtube.googleapis.com": "YouTube",
        "tiktok.com": "TikTok", "tiktokcdn.com": "TikTok", "tiktokcdn-us.com": "TikTok", "tiktokcdn-eu.com": "TikTok", "tiktokv.com": "TikTok", "ttwstatic.com": "TikTok",
        "telegram.org": "Telegram", "telegram.me": "Telegram", "t.me": "Telegram", "telegra.ph": "Telegram", "telesco.pe": "Telegram", "tdesktop.com": "Telegram",
        "whatsapp.com": "WhatsApp", "whatsapp.net": "WhatsApp", "wa.me": "WhatsApp",
        "signal.org": "Signal", "whispersystems.org": "Signal", "signal.me": "Signal",
        "github.com": "GitHub", "githubusercontent.com": "GitHub", "githubassets.com": "GitHub", "github.io": "GitHub",
        "linkedin.com": "LinkedIn", "licdn.com": "LinkedIn", "lnkd.in": "LinkedIn",
        "wikipedia.org": "Wikipedia", "wikimedia.org": "Wikipedia",
        "reddit.com": "Reddit", "redd.it": "Reddit", "redditmedia.com": "Reddit", "redditstatic.com": "Reddit",
        "twitch.tv": "Twitch", "ttvnw.net": "Twitch", "jtvnw.net": "Twitch", "twitchcdn.net": "Twitch",
        "kick.com": "Kick",
        "spotify.com": "Spotify", "scdn.co": "Spotify", "spotifycdn.com": "Spotify",
        "soundcloud.com": "SoundCloud", "sndcdn.com": "SoundCloud",
        "imgur.com": "Imgur",
        "steampowered.com": "Steam", "steamcommunity.com": "Steam", "steamstatic.com": "Steam", "steamcontent.com": "Steam", "steamserver.net": "Steam", "steam-chat.com": "Steam", "steamusercontent.com": "Steam",
        "epicgames.com": "EpicGames", "epicgames.dev": "EpicGames", "fortnite.com": "EpicGames",
        "riotgames.com": "RiotGames", "riotcdn.net": "RiotGames", "leagueoflegends.com": "RiotGames", "playvalorant.com": "RiotGames", "pvp.net": "RiotGames",
        "ea.com": "EA", "origin.com": "EA",
        "ubisoft.com": "Ubisoft", "ubi.com": "Ubisoft",
        "rockstargames.com": "RockstarGames",
        "playstation.com": "PlayStation", "playstation.net": "PlayStation",
        "pinterest.com": "Pinterest", "pinimg.com": "Pinterest",
        "medium.com": "Medium",
        "netflix.com": "Netflix", "nflxvideo.net": "Netflix", "nflximg.net": "Netflix", "nflxext.com": "Netflix", "nflxso.net": "Netflix",
        "vimeo.com": "Vimeo", "vimeocdn.com": "Vimeo",
        "viber.com": "Viber",
        "vk.com": "VK", "vk.ru": "VK", "userapi.com": "VK",
        "threads.net": "Threads", "threads.com": "Threads",
        "bsky.app": "Bluesky", "bsky.social": "Bluesky",
        "tumblr.com": "Tumblr",
        "patreon.com": "Patreon", "patreonusercontent.com": "Patreon",
        "notion.so": "Notion", "notion.com": "Notion",
        "quora.com": "Quora",
        "wattpad.com": "Wattpad",
        "duckduckgo.com": "DuckDuckGo",
        "dropbox.com": "Dropbox", "dropboxusercontent.com": "Dropbox",
        "zoom.us": "Zoom", "zoom.com": "Zoom",
        "cloudflare.com": "Cloudflare", "cloudflare-dns.com": "Cloudflare",
        "openai.com": "OpenAI", "chatgpt.com": "OpenAI", "oaistatic.com": "OpenAI", "oaiusercontent.com": "OpenAI",
        "claude.ai": "Claude",
        "google.com": "Google", "google.com.tr": "Google", "google.ru": "Google", "google.de": "Google", "googleapis.com": "Google", "gstatic.com": "Google", "googleusercontent.com": "Google", "ggpht.com": "Google", "gvt1.com": "Google",
        "microsoft.com": "Microsoft", "microsoftonline.com": "Microsoft", "live.com": "Microsoft", "office.com": "Microsoft", "office365.com": "Microsoft", "outlook.com": "Microsoft", "windowsupdate.com": "Microsoft", "windows.com": "Microsoft", "bing.com": "Microsoft",
        "codeshare.me": "codeshare.me",
    ]

    /* Whose site it is, its parts from the left dropped one by one; nil: nobody's here. */
    static func site(_ host: String) -> String? {
        var parts = host.lowercased().split(separator: ".")
        while !parts.isEmpty {
            if let name = sites[parts.joined(separator: ".")] { return image(name) }
            parts.removeFirst()
        }
        return nil
    }

    /* The first of them a line of the log names; nil: none. */
    static func named(_ line: String) -> String? {
        for word in line.split(whereSeparator: { !($0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == ".")) }) where word.contains(".") {
            if let logo = site(String(word)) { return logo }
        }
        return nil
    }
}
