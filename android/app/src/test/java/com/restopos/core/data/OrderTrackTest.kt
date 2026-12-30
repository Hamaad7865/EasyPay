package com.restopos.core.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// How long a table's or a quick sale's food is followed between the kitchen
// and the guest, and what the till says when it is up.
class OrderTrackTest {
    private val now = 1_800_000_000_000L
    private fun ago(minutes: Int) = now - minutes * 60_000L
    private fun follows(status: String, sent: Int, ready: Int? = null, served: Int? = null) =
        OrderTrack.follows(status, ago(sent), ready?.let(::ago), served?.let(::ago), now)

    @Test fun an_open_order_is_followed_until_it_is_served() {
        assertTrue(follows("open", 1))
        assertTrue(follows("open", 180))
        assertTrue(follows("open", 180, ready = 90))
        assertFalse(follows("open", 20, ready = 5, served = 1))
        assertFalse(follows("open", 12 * 60 + 1))
    }

    @Test fun one_paid_before_it_was_cooked_is_followed_for_an_hour() {
        assertTrue(follows("paid", 59))
        assertFalse(follows("paid", 61))
        // from when the food was up, once it is
        assertTrue(follows("paid", 70, ready = 5))
        assertFalse(follows("paid", 130, ready = 61))
    }

    @Test fun a_cancelled_order_is_nobodys_food() = assertFalse(follows("cancelled", 1))

    @Test fun only_takeaways_and_deliveries_have_a_place_of_their_own() {
        assertEquals(listOf("takeaway", "delivery"), listOf("dine", "counter", "tab", "takeaway", "delivery").filter(OrderTrack::ownStage))
    }

    @Test fun a_table_is_brought_its_food_and_the_rest_is_handed_over() {
        assertEquals("Table 5: food is ready", OrderTrack.says("dine", "Table 5"))
        assertEquals("C-07 is ready to hand over", OrderTrack.says("counter", "C-07"))
        assertEquals("A-12 is ready to hand over", OrderTrack.says("takeaway", "A-12"))
    }
}
