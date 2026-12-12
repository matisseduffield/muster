package com.matisseduffield.muster

import java.time.LocalDate
import java.time.ZoneId

/**
 * The words of a New plans notification, exactly as the server writes them for
 * iPhone: "Sam made a plan" and "Dinner at Nonna's, Friday 12 December at 7 pm.
 * Can you make it?". A plan whose words end in . ! or ? is joined to its date by
 * a space alone: "Drinks! Friday 12 December at 7 pm. Can you make it?".
 * English names whatever the phone's language, as the page writes dates.
 *
 * And of a plan that changed, again as the server writes them: "Sam changed a
 * plan" with "Dinner, now Saturday 13 December at 7 pm." (moved) or "Dinner,
 * Friday 12 December at 7 pm. New place." (the place itself is never said), and
 * "Sam called off a plan" with "Dinner, Friday 12 December at 7 pm.".
 */
object PlanWords {
    private val DAYS = arrayOf("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
    private val MONTHS = arrayOf(
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December",
    )

    fun title(name: String) = "$name made a plan"

    /** "7 pm", "7:30 pm", "12 pm", "12 am": minutes only when not on the hour. */
    fun clock(mins: Int): String {
        val h = (mins / 60) % 24
        val m = mins % 60
        val h12 = (h + 11) % 12 + 1
        return "$h12${if (m == 0) "" else ":" + m.toString().padStart(2, '0')} ${if (h < 12) "am" else "pm"}"
    }

    /** "Friday 12 December", from "2026-12-12"; null for anything that isn't a date. */
    fun day(day: String): String? {
        val d = runCatching { LocalDate.parse(day) }.getOrNull() ?: return null
        return "${DAYS[d.dayOfWeek.value - 1]} ${d.dayOfMonth} ${MONTHS[d.monthValue - 1]}"
    }

    fun body(text: String, day: String, mins: Int): String? {
        val words = text.trim()
        val date = day(day) ?: return null
        if (words.isEmpty() || mins !in 0..1439) return null
        val join = if (words.endsWith(".") || words.endsWith("!") || words.endsWith("?")) " " else ", "
        return "$words$join$date at ${clock(mins)}. Can you make it?"
    }

    /** The title for a plan moved or given a new place ("moved", "place") or called off ("off"). No name: nobody is named. */
    fun changeTitle(kind: String, name: String?): String {
        val who = name?.trim().orEmpty()
        return if (kind == "off") { if (who.isEmpty()) "A plan was called off" else "$who called off a plan" }
        else { if (who.isEmpty()) "A plan changed" else "$who changed a plan" }
    }

    /** Under it: the plan with its day and time (the new ones, for a plan that moved). */
    fun changeBody(kind: String, text: String, day: String, mins: Int): String? {
        val words = text.trim()
        val date = day(day) ?: return null
        if (words.isEmpty() || mins !in 0..1439) return null
        val ends = words.endsWith(".") || words.endsWith("!") || words.endsWith("?")
        val join = if (ends) " " else ", "
        val at = "$date at ${clock(mins)}"
        return when (kind) {
            "off" -> "$words$join$at."
            "moved" -> "$words$join${if (ends) "Now" else "now"} $at."
            else -> "$words$join$at. New place."
        }
    }

    /**
     * When the phone reminds of a plan, as the page sets it (remindAt in
     * web/lib.js): 9 on the morning of its day, or two hours before a plan that
     * starts before 11. Null for anything that isn't a date and a time.
     */
    fun remindAt(day: String, mins: Int, zone: ZoneId = ZoneId.systemDefault()): Long? {
        val d = runCatching { LocalDate.parse(day) }.getOrNull() ?: return null
        if (mins !in 0..1439) return null
        val m = if (mins >= 660) 540 else maxOf(0, mins - 120)
        return d.atTime(m / 60, m % 60).atZone(zone).toInstant().toEpochMilli()
    }

    /** What a reminder moved here says until the page next writes it in full. */
    fun today(mins: Int) = "Today at ${clock(mins)}"
}
