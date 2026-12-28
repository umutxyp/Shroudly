package me.codeshare.shroudly

import android.annotation.TargetApi
import android.content.Context
import android.net.ConnectivityManager
import android.os.Build
import java.net.InetAddress
import java.net.InetSocketAddress

/*
 * Which app a connection is, for "Apps always through Tor" (any app of this
 * device): the tunnel tells the engine each connection as the app has it
 * (cpp/hev_note.c), and while an app is picked the engine asks here whose it
 * is. Android answers that to the running VPN alone, from Android 10
 * (ConnectivityManager.getConnectionOwnerUid). Asked only then, kept nowhere.
 */
object AppOwners {
    /* A connection as the tunnel's note has it (core/src/appof.h). */
    class Flow(val protocol: Int, val local: InetSocketAddress, val remote: InetSocketAddress)

    private const val NOTE = 40
    private var thread: Thread? = null

    fun possible(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

    @Synchronized
    fun open(ctx: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || thread?.isAlive == true || EngineNative.loadError != null) return
        val cm = ctx.applicationContext.getSystemService(ConnectivityManager::class.java) ?: return
        EngineNative.ownersOpen(true)
        thread = Thread({ answer(cm) }, "app-owners").apply { isDaemon = true; start() }
    }

    @Synchronized
    fun close() {
        if (thread == null) return
        thread = null
        EngineNative.ownersOpen(false)
    }

    @TargetApi(Build.VERSION_CODES.Q)
    private fun answer(cm: ConnectivityManager) {
        val note = ByteArray(NOTE)
        while (true) {
            val question = EngineNative.ownerAsked(note)
            if (question < 0) return
            val uid = try { flow(note)?.let { cm.getConnectionOwnerUid(it.protocol, it.local, it.remote) } ?: -1 } catch (_: Exception) { -1 }
            EngineNative.ownerIs(question, uid)
        }
    }

    /* null for a note that is not one (pure, for the tests). */
    fun flow(b: ByteArray): Flow? {
        if (b.size != NOTE || b[0].toInt() != 6 || b[1] != 'S'.code.toByte()) return null
        val protocol = b[2].toInt()
        val bytes = when (b[3].toInt()) { 4 -> 4; 6 -> 16; else -> return null }
        if (protocol != 6 && protocol != 17) return null
        fun port(at: Int) = (b[at].toInt() and 255 shl 8) or (b[at + 1].toInt() and 255)
        fun end(ip: Int, port: Int) = InetSocketAddress(InetAddress.getByAddress(b.copyOfRange(ip, ip + bytes)), port(port))
        return Flow(protocol, end(8, 4), end(24, 6))
    }
}
