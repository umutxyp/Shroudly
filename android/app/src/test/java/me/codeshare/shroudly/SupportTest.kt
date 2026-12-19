package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class SupportTest {
    private val data = Support.parse(
        generateSequence(File("").absoluteFile) { it.parentFile }
            .map { File(it, "android/app/src/main/assets/donate.txt") }.first { it.exists() }.readText(),
    )

    /* The desktop's file, as gen-donate.js writes it: the PayPal campaign
     * only, no bank account. */
    @Test
    fun readsTheDesktopsPaypalCampaign() {
        assertEquals("https://www.paypal.com/donate?campaign_id=BV7WTVT9VJQQ6", data.paypal)
        assertEquals(setOf("BY", "CU", "IR", "KP", "RU", "SY"), data.noPay)
    }

    /* Lines of another kind (the bank accounts once there) are passed over. */
    @Test
    fun passesOverOtherLines() {
        val d = Support.parse("paypal https://p\nrecipient X\naccount try TRY TR\nfield iban TR00\nbank B\nnopay RU")
        assertEquals("https://p", d.paypal)
        assertEquals(setOf("RU"), d.noPay)
    }

    @Test
    fun noCardWhereNoWayOfGivingWorks() {
        assertFalse(data.canPayFrom("IR"))
        assertFalse(data.canPayFrom("ru"))
        assertTrue(data.canPayFrom("TR"))
        assertTrue(data.canPayFrom(""))
    }

    @Test
    fun theCardWaitsAndRests() {
        val day = 24L * 60 * 60 * 1000
        val first = 1_000_000_000_000L
        assertFalse(Support.due(first, 0, first + 2 * day))
        assertTrue(Support.due(first, 0, first + 3 * day))
        assertFalse(Support.due(first, first + 3 * day, first + 30 * day))
        assertTrue(Support.due(first, first + 3 * day, first + 63 * day))
    }
}
