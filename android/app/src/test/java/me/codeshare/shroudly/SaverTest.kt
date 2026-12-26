package me.codeshare.shroudly

import android.content.SharedPreferences
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.lang.reflect.Proxy
import java.util.concurrent.atomic.AtomicInteger

class SaverTest {
    private val kept = java.util.concurrent.ConcurrentHashMap<String, String>()
    private val writes = AtomicInteger()

    private val prefs = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(SharedPreferences::class.java)) { self, m, a ->
        when (m.name) {
            "getString" -> kept[a[0]] ?: a[1]
            "edit" -> {
                val now = HashMap<String, String>()
                Proxy.newProxyInstance(javaClass.classLoader, arrayOf(SharedPreferences.Editor::class.java)) { e, em, ea ->
                    when (em.name) {
                        "putString" -> { now[ea[0] as String] = ea[1] as String; e }
                        "commit" -> { writes.incrementAndGet(); kept.putAll(now); true }
                        else -> throw UnsupportedOperationException(em.name) // apply() is what this is instead of
                    }
                }
            }
            "hashCode" -> System.identityHashCode(self)
            "equals" -> self === a[0]
            else -> throw UnsupportedOperationException(m.name)
        }
    } as SharedPreferences

    @Test
    fun manyChangesAreOneWriteAndReadAtOnce() {
        val s = Saver(delayMs = 60_000)
        for (i in 1..50) s.put(prefs, "learned", "v$i")
        s.put(prefs, "avoid", "a")
        assertEquals("v50", s.get(prefs, "learned"))
        assertNull(kept["learned"])
        s.write()
        assertEquals(1, writes.get())
        assertEquals("v50", kept["learned"])
        assertEquals("a", s.get(prefs, "avoid"))
        s.write()
        assertEquals(1, writes.get())
    }

    @Test
    fun isWrittenByItselfAMomentLater() {
        val s = Saver(delayMs = 20)
        s.put(prefs, "learned", "one")
        val until = System.nanoTime() + 5_000_000_000L
        while (kept["learned"] != "one" && System.nanoTime() < until) Thread.sleep(5)
        assertEquals("one", kept["learned"])
        s.put(prefs, "learned", "two")
        while (kept["learned"] != "two" && System.nanoTime() < until) Thread.sleep(5)
        assertEquals("two", kept["learned"])
    }
}
