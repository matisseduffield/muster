package com.matisseduffield.muster

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDateTime
import java.time.ZoneId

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

    // The same words as tests/push.test.js holds the server to.
    @Test
    fun changes() {
        assertEquals("Sam changed a plan", PlanWords.changeTitle("moved", "Sam"))
        assertEquals("Sam changed a plan", PlanWords.changeTitle("place", " Sam "))
        assertEquals("Sam called off a plan", PlanWords.changeTitle("off", "Sam"))
        assertEquals("A plan changed", PlanWords.changeTitle("moved", null))
        assertEquals("A plan was called off", PlanWords.changeTitle("off", " "))
        assertEquals("Pub, now Sunday 6 December at 7:30 pm.", PlanWords.changeBody("moved", "Pub", "2026-12-06", 1170))
        assertEquals("Drinks! Now Tuesday 8 December at 8 pm.", PlanWords.changeBody("moved", "Drinks!", "2026-12-08", 1200))
        assertEquals("Pub, Sunday 6 December at 7:30 pm. New place.", PlanWords.changeBody("place", "Pub", "2026-12-06", 1170))
        assertEquals("Pub, Sunday 6 December at 7:30 pm.", PlanWords.changeBody("off", " Pub ", "2026-12-06", 1170))
        assertEquals("Lunch. Tuesday 8 December at 12 pm.", PlanWords.changeBody("off", "Lunch.", "2026-12-08", 720))
        assertNull(PlanWords.changeBody("off", "", "2026-12-08", 720))
        assertNull(PlanWords.changeBody("moved", "x", "soon", 720))
    }

    // The same times as tests/lib.test.js holds the page's remindAt to, in the same zone.
    @Test
    fun reminders() {
        val zone = ZoneId.of("Australia/Adelaide")
        val at = { y: Int, m: Int, d: Int, h: Int, min: Int -> LocalDateTime.of(y, m, d, h, min).atZone(zone).toInstant().toEpochMilli() }
        assertEquals(at(2026, 12, 12, 9, 0), PlanWords.remindAt("2026-12-12", 1140, zone))
        assertEquals(at(2026, 12, 12, 9, 0), PlanWords.remindAt("2026-12-12", 660, zone))
        assertEquals(at(2026, 12, 12, 8, 59), PlanWords.remindAt("2026-12-12", 659, zone))
        assertEquals(at(2026, 12, 12, 5, 0), PlanWords.remindAt("2026-12-12", 420, zone))
        assertEquals(at(2026, 12, 12, 0, 0), PlanWords.remindAt("2026-12-12", 60, zone))
        assertEquals(at(2026, 10, 4, 9, 0), PlanWords.remindAt("2026-10-04", 1140, zone))
        assertNull(PlanWords.remindAt("soon", 1140, zone))
        assertNull(PlanWords.remindAt("2026-12-12", 1440, zone))
        assertEquals("Today at 7:30 pm", PlanWords.today(1170))
    }
}
