package me.codeshare.shroudly

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/*
 * Debug builds only (src/debug). adb cannot start a VPN service itself, so
 * scripts/emulator-smoke.sh starts this instead:
 *
 *   am start -n me.codeshare.shroudly/.DebugControlActivity --es cmd start|stop|stats|report
 *   am start -n me.codeshare.shroudly/.DebugControlActivity --es cmd test --es what engine-stop|tunnel-stop|path-check
 *
 * The VPN consent has to be granted first (appops ACTIVATE_VPN allow). "test"
 * makes one part fail while protection is on (ShroudlyVpnService.ACTION_TEST).
 * "report" writes the head of what "Share logs" sends to logcat.
 * "adblock-on" / "adblock-off" set "Block ads and trackers".
 * "exclude" (extra "pkg", empty for none) sets "Apps that skip Shroudly".
 * "tor-app" (extra "pkg", empty for none) sets "Apps always through Tor"
 * to that app; "tor-off" turns the last way out off again.
 * "dns" (extras "kind" and "server"; no kind: automatic; "strict": "true"
 * for "Only this server") sets "DNS server".
 * "surface" (extra "kind": "glass" or "solid") sets "Liquid glass".
 */
class DebugControlActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        when (intent.getStringExtra("cmd")) {
            "start" -> Protector.start(this)
            "stop" -> Protector.stop(this)
            // VPN or proxy only, as Settings sets it (extra "mode": "vpn" or "proxy").
            "mode" -> AppSettings.setProxyOnly(this, intent.getStringExtra("mode") == "proxy")
            // "Allow automation apps", as Settings sets it (extra "on": "true" or "false").
            "remote" -> AppSettings.setRemoteControl(this, intent.getStringExtra("on") == "true")
            "stats" -> Protector.tell(this, ShroudlyVpnService.ACTION_STATS)
            "test" -> Protector.tell(this, ShroudlyVpnService.ACTION_TEST, intent.getStringExtra("what"))
            // "Block ads and trackers" on or off, as the switch in Settings does.
            "adblock-on", "adblock-off" -> {
                AdBlock.setEnabled(this, intent.getStringExtra("cmd") == "adblock-on")
                Protector.tell(this, ShroudlyVpnService.ACTION_ADBLOCK)
            }
            // Solid cards or glass, as Settings sets it (extra "kind").
            "surface" -> Glass.set(this, intent.getStringExtra("kind") == "glass")
            // "Apps that skip Shroudly", as Settings sets it: one package, or none.
            "exclude" -> {
                val pkg = intent.getStringExtra("pkg")
                AppSettings.setExcluded(this, if (pkg.isNullOrEmpty()) emptySet() else setOf(pkg))
                startService(Intent(this, ShroudlyVpnService::class.java).setAction(ShroudlyVpnService.ACTION_SETTINGS).putExtra("what", "apps"))
            }
            // Any app always through Tor, as Settings sets it: one package, or none.
            "tor-app" -> Conns.setTorPackages(this, setOfNotNull(intent.getStringExtra("pkg")?.takeIf { it.isNotEmpty() }))
            "tor-off" -> {
                TorRoute.setEnabled(this, false)
                Protector.tell(this, ShroudlyVpnService.ACTION_SETTINGS, "torLastResort")
            }
            // "DNS server", as Settings sets it.
            "dns" -> {
                val kind = intent.getStringExtra("kind")?.takeIf { it.isNotEmpty() }
                val server = intent.getStringExtra("server")
                AppSettings.setCustomDns(this, kind, server, intent.getStringExtra("strict") == "true")
                val spec = AppSettings.customDns(this)
                val alone = if (AppSettings.customDnsStrict(this)) " (only this one)" else ""
                ShroudlyVpnService.log(if (spec == null) "DNS server: automatic" else "DNS server: ${CustomDns.shown(spec)}$alone")
                Protector.tell(this, ShroudlyVpnService.ACTION_SETTINGS, "dns")
            }
            "report" -> Diagnostics.report(this).lineSequence().takeWhile { it.isNotEmpty() }
                .forEach { android.util.Log.i("Shroudly", "report: $it") }
            else -> ShroudlyVpnService.log("debug control: unknown command")
        }
        finish()
    }
}
