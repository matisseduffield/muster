package com.matisseduffield.muster

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.edit
import org.json.JSONArray
import org.json.JSONObject

/**
 * The Sunday reminder, and the reminder on the day of a plan. The page works
 * out which weeks still want an answer and which plans are coming, and hands
 * over one notice for each ("notify"); the phone shows each at its time. No
 * server is involved. A weekly notice carries its week ("week"), and a tap on
 * it opens that week's evenings. One alarm is kept, for the earliest notice; when it
 * rings, what's due is shown and the next is set.
 *
 * A plan's notice carries its plan ("plan"): it shows as plans do and opens
 * the plan. When a push says the plan is off or has moved while the page is
 * away, Plans takes the notice off or moves it here.
 */
object Reminders {
    private const val PREFS = "reminders"
    // Kept from the weekend-only app so a person's settings for it carry over.
    private const val CHANNEL = "weekend"
    const val EXTRA_OPEN = "open"
    const val EXTRA_WEEK = "week"
    val GROUP_PATH = Regex("^/g/[A-Za-z0-9_-]{22}$")
    // The week a weekly notice asks about, as its Monday: a tap opens that week's evenings.
    val WEEK = Regex("^\\d{4}-\\d{2}-\\d{2}$")

    // A notice this late is about a week that's well under way.
    private const val STALE_MS = 3 * 24 * 60 * 60 * 1000L
    // A plan's says "Today": it is not shown once its day is nearly over.
    private const val PLAN_STALE_MS = 12 * 60 * 60 * 1000L

    // Notices kept before 2.0 are the Thursday ones about a weekend. When the
    // app is updated (or the phone restarts) they are dropped unseen, so the
    // old day never rings as well as the new one; the page sets the Sunday
    // ones the next time the app opens, with the reminder still on.
    private const val SHAPE = 2

    fun allowed(context: Context) = NotificationManagerCompat.from(context).areNotificationsEnabled()

    /** The page's list replaces the stored one. */
    @Synchronized
    fun set(context: Context, items: JSONArray) {
        val kept = JSONArray()
        for (i in 0 until minOf(items.length(), 16)) {
            val o = items.optJSONObject(i) ?: continue
            val open = o.optString("open")
            if (o.optLong("at") <= 0 || !GROUP_PATH.matches(open)) continue
            val item = JSONObject()
                .put("id", o.optString("id").take(40))
                .put("at", o.optLong("at"))
                .put("title", o.optString("title").take(80))
                .put("body", o.optString("body").take(160))
                .put("open", open)
            o.optString("plan").takeIf { Plans.ID.matches(it) }?.let { item.put("plan", it) }
            o.optString("week").takeIf { WEEK.matches(it) }?.let { item.put("week", it) }
            kept.put(item)
        }
        save(context, kept)
        schedule(context)
    }

    /** A plan was called off: its reminder goes. */
    @Synchronized
    fun planGone(context: Context, plan: String) {
        val all = load(context)
        val kept = JSONArray()
        for (i in 0 until all.length()) all.getJSONObject(i).takeIf { it.optString("plan") != plan }?.let { kept.put(it) }
        if (kept.length() == all.length()) return
        save(context, kept)
        schedule(context)
    }

    /**
     * A plan moved to another day or time: its reminder, if one is waiting,
     * moves with it (or goes, when the new time for it has already passed).
     */
    @Synchronized
    fun planMoved(context: Context, plan: String, day: String, mins: Int) {
        val all = load(context)
        val at = PlanWords.remindAt(day, mins)
        val kept = JSONArray()
        var found = false
        for (i in 0 until all.length()) {
            val o = all.getJSONObject(i)
            if (o.optString("plan") != plan) { kept.put(o); continue }
            found = true
            if (at != null && at > System.currentTimeMillis()) kept.put(o.put("at", at).put("body", PlanWords.today(mins)))
        }
        if (!found) return
        save(context, kept)
        schedule(context)
    }

    /** Shows what's due, drops it, and sets the alarm for the next. */
    @Synchronized
    fun ring(context: Context) {
        if (context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getInt("shape", 1) < SHAPE) {
            save(context, JSONArray())
            schedule(context)
            return
        }
        val now = System.currentTimeMillis()
        val later = JSONArray()
        val all = load(context)
        for (i in 0 until all.length()) {
            val o = all.getJSONObject(i)
            val at = o.optLong("at")
            if (at > now) later.put(o) else if (now - at < (if (o.has("plan")) PLAN_STALE_MS else STALE_MS)) show(context, o)
        }
        save(context, later)
        schedule(context)
    }

    private fun load(context: Context): JSONArray =
        runCatching { JSONArray(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("items", "[]")) }
            .getOrDefault(JSONArray())

    private fun save(context: Context, items: JSONArray) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit {
            putString("items", items.toString())
            putInt("shape", SHAPE)
        }

    private fun schedule(context: Context) {
        val alarms = context.getSystemService(AlarmManager::class.java) ?: return
        val ring = PendingIntent.getBroadcast(
            context, 0, Intent(context, ReminderReceiver::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val all = load(context)
        val next = (0 until all.length()).minOfOrNull { all.getJSONObject(it).optLong("at") }
        if (next == null) alarms.cancel(ring)
        // Not an exact alarm: Android may show it a little after the time.
        else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, ring)
    }

    private fun show(context: Context, item: JSONObject) {
        if (!allowed(context)) return
        val plan = item.optString("plan")
        if (Plans.ID.matches(plan)) {
            Plans.show(context, item.optString("open").removePrefix("/g/"), plan, item.optString("title").ifEmpty { "Muster" }, item.optString("body"))
            return
        }
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.reminder_channel), NotificationManager.IMPORTANCE_DEFAULT),
        )
        val id = item.optString("id").hashCode()
        val open = PendingIntent.getActivity(
            context, id,
            Intent(context, MainActivity::class.java)
                .putExtra(EXTRA_OPEN, item.optString("open"))
                .apply { item.optString("week").takeIf { WEEK.matches(it) }?.let { putExtra(EXTRA_WEEK, it) } }
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notice = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_muster)
            .setContentTitle(item.optString("title").ifEmpty { "Muster" })
            .setContentText(item.optString("body"))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        runCatching { manager.notify(id, notice) }
    }
}

/** The alarm ringing, the phone restarting, or the app being updated. */
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = Reminders.ring(context)
}
