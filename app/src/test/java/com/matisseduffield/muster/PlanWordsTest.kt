package com.matisseduffield.muster

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

// The same dates and times as tests/lib.test.js, where the page's dayWhen and
// clock (the server's words) are held to them.
class PlanWordsTest {
    @Test
    fun times() {
        assertEquals("7 pm", PlanWords.clock(1140))
        assertEquals("7:30 pm", PlanWords.clock(1170))
        assertEquals("12 pm", PlanWords.clock(720))
        assertEquals("12 am", PlanWords.clock(0))
        assertEquals("12:05 am", PlanWords.clock(5))
        assertEquals("9:15 am", PlanWords.clock(555))
        assertEquals("11:30 pm", PlanWords.clock(1410))
    }

    @Test
    fun dates() {
        assertEquals("Friday 11 December", PlanWords.day("2026-12-11"))
        assertEquals("Saturday 5 December", PlanWords.day("2026-12-05"))
        assertEquals("Friday 1 January", PlanWords.day("2027-01-01"))
        assertEquals("Monday 7 December", PlanWords.day("2026-12-07"))
        assertEquals("Sunday 6 December", PlanWords.day("2026-12-06"))
        assertNull(PlanWords.day("2026-13-01"))
        assertNull(PlanWords.day(""))
    }

    @Test
    fun words() {
        assertEquals("Sam made a plan", PlanWords.title("Sam"))
        assertEquals(
            "Dinner at Nonna's, Friday 11 December at 7 pm. Can you make it?",
            PlanWords.body("Dinner at Nonna's", "2026-12-11", 1140),
        )
        assertEquals("Drinks! Friday 11 December at 7 pm. Can you make it?", PlanWords.body("Drinks!", "2026-12-11", 1140))
        assertEquals("Pub? Saturday 5 December at 7:30 pm. Can you make it?", PlanWords.body(" Pub? ", "2026-12-05", 1170))
        assertEquals("Lunch. Friday 1 January at 12 pm. Can you make it?", PlanWords.body("Lunch.", "2027-01-01", 720))
        assertEquals("Late one, Monday 7 December at 12 am. Can you make it?", PlanWords.body("Late one", "2026-12-07", 0))
        assertNull(PlanWords.body("", "2026-12-07", 0))
        assertNull(PlanWords.body("x", "soon", 0))
        assertNull(PlanWords.body("x", "2026-12-07", 1440))
    }
}
