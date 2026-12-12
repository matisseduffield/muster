package com.matisseduffield.muster

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.content.edit
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailabilityLight
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.LocalDateTime
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Plans. When someone makes a plan, moves it or calls it off, the server wakes
 * this phone with a blank push through Firebase (nothing in it: Google sees no
 * group, plan or name). The app then asks Muster itself for each group the page
 * listed ("watch") and writes a notification for each plan it hasn't seen (and
 * not for plans by people hidden in that group on this phone), and for each plan
 * to come that is no longer as the page last saw it: on another day or at
 * another time, at a new place, or gone. The phone's own reminder for that plan
 * (Reminders) moves or goes with it. The page gives each group this phone's push
 * address ("pushToken"); switched off, it takes it back.
 *
 * Built without the four Firebase settings, Firebase never starts: there is no
 * address, the page is never answered, and nothing here does anything.
 */
object Plans {
    // Not in the phone's backup (res/xml): a copy restored onto another phone
    // would hand the page the old phone's address.
    private const val PREFS = "plans"
    private const val CHANNEL = "plans"
    const val EXTRA_PLAN = "plan"
    private const val SITE = "https://muster.teloone.au"
    val ID = Regex("^[A-Za-z0-9_-]{22}$")

    private const val GROUPS = 20
    private const val SEEN = 100
    private const val HIDDEN = 40
    // Plans to come kept per group, to tell a change by.
    private const val COMING = 30
    private const val PER_WAKE = 3
    private const val DAY_MS = 24 * 60 * 60 * 1000L
    // Everything a wake does is over in this long, however slow the signal.
    private const val BUDGET_MS = 8000L
    // Groups fetched at the same time.
    private const val FETCHERS = 4

    /** The page, while the app is on screen. Called from any thread. */
    @Volatile
    var page: ((JSONObject) -> Unit)? = null

    /**
     * Whether pushes can work on this phone: Firebase was given its settings
     * when the app was built and started, and Google Play services is there to
     * deliver them. The page offers New plans only when this is true.
     */
    fun ready(context: Context) = runCatching {
        FirebaseApp.getApps(context).isNotEmpty() &&
            GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS
    }.getOrDefault(false)

    /** New plans off: Firebase lets go of this phone's address and makes no new one until asked. */
    @Suppress("DEPRECATION")
    fun off(context: Context) {
        prefs(context).edit { remove("token") }
        if (!ready(context)) return
        runCatching {
            val fcm = FirebaseMessaging.getInstance()
            fcm.isAutoInitEnabled = false
            fcm.deleteToken()
        }
    }

    fun tokenMessage(token: String): JSONObject = JSONObject().put("type", "pushToken").put("kind", "a").put("token", token)

    /**
     * The page asked for this phone's address: given if Firebase has one, never
     * otherwise. getToken is marked old in Firebase 26 (register() and
     * onRegistered are the new way) but still answers directly, which is what the
     * page needs.
     */
    @Suppress("DEPRECATION")
    fun token(context: Context, done: (String) -> Unit) {
        if (!ready(context)) return
        runCatching {
            val fcm = FirebaseMessaging.getInstance()
            // Off in the manifest until now, so no address is made before New plans is on.
            fcm.isAutoInitEnabled = true
            fcm.token.addOnCompleteListener { task ->
                if (task.isSuccessful) task.result?.takeIf { it.isNotBlank() }?.let(done)
            }
        }
    }

    /**
     * Firebase changed the address: kept until the page next says hello (in case
     * this one never reaches it), and sent now as well if the page is there.
     */
    fun newToken(context: Context, token: String) {
        prefs(context).edit { putString("token", token) }
        page?.invoke(tokenMessage(token))
    }

    /** An address that came while the app was away, once. */
    fun takeToken(context: Context): String? {
        val p = prefs(context)
        return p.getString("token", null)?.also { p.edit { remove("token") } }
    }

    /**
     * The page's list replaces the stored one: up to 20 groups, each with me,
     * the plans it knows (up to 100), the people hidden there, and the plans to
     * come as they stand (up to 30). Plans notified here that the page hasn't
     * fetched yet stay seen, so none notifies twice.
     */
    fun watch(context: Context, groups: JSONArray) = synchronized(this) {
        val old = load(context).associateBy { it.id }
        val kept = mutableListOf<Watched>()
        for (i in 0 until minOf(groups.length(), GROUPS)) {
            val g = groups.optJSONObject(i) ?: continue
            val id = g.optString("id")
            val me = g.optString("me")
            if (!ID.matches(id) || !ID.matches(me) || kept.any { it.id == id }) continue
            val seen = ids(g.optJSONArray("seen"))
            val had = old[id]?.takeIf { it.me == me }?.seen.orEmpty().filter { it !in seen }
            kept += Watched(id, me, (seen + had).takeLast(SEEN), ids(g.optJSONArray("hide")).take(HIDDEN), coming(g.optJSONArray("plans")))
        }
        save(context, kept)
    }

    /**
     * The blank push. Each watched group is fetched at once, a few at a time, and
     * the whole wake is over within BUDGET_MS whatever the signal does. A plan
     * shows whether or not the app is open (as on iPhone); open, the page also
     * fetches its own group now.
     */
    fun wake(context: Context) {
        page?.invoke(JSONObject().put("type", "wake"))
        if (!Reminders.allowed(context)) return
        val until = System.currentTimeMillis() + BUDGET_MS
        val groups = synchronized(this) { load(context) }
        if (groups.isEmpty()) return
        val pool = Executors.newFixedThreadPool(minOf(FETCHERS, groups.size))
        val asked = groups.map { g -> g to pool.submit<JSONObject?> { fetch(g.id, until) } }
        val shown = mutableMapOf<String, MutableList<String>>()
        val changed = mutableMapOf<String, List<Change>>()
        var count = 0
        try {
            for ((g, answer) in asked) {
                val left = until - System.currentTimeMillis()
                if (left <= 0) break
                val state = runCatching { answer.get(left, TimeUnit.MILLISECONDS) }.getOrNull() ?: continue
                for ((plan, title, body) in fresh(state, g.me, g.seen.toSet(), g.hide.toSet())) {
                    if (count >= PER_WAKE) break
                    if (show(context, g.id, plan, title, body)) {
                        count++
                        shown.getOrPut(g.id) { mutableListOf() } += plan
                    }
                }
                val news = changes(state, g)
                if (news.isEmpty()) continue
                changed[g.id] = news
                for (c in news) {
                    // The phone's own reminder follows the plan, said or not.
                    if (c.kind == "off") Reminders.planGone(context, c.id)
                    else if (c.kind == "moved") Reminders.planMoved(context, c.id, c.day, c.mins)
                    // A plan that is off has nothing to open but its group.
                    if (c.title != null && c.body != null && count < PER_WAKE && show(context, g.id, c.id, c.title, c.body, c.kind != "off")) count++
                }
            }
        } finally {
            // Whatever is still on its way is given up.
            pool.shutdownNow()
        }
        if (shown.isEmpty() && changed.isEmpty()) return
        // Read again: the page may have sent a new list meanwhile. Each change is kept
        // as the plan now stands, so it is told once.
        synchronized(this) {
            save(context, load(context).map { w ->
                val news = changed[w.id].orEmpty().associateBy { it.id }
                w.copy(
                    seen = (w.seen + shown[w.id].orEmpty()).takeLast(SEEN),
                    plans = w.plans.mapNotNull { k ->
                        val c = news[k.id]
                        when {
                            c == null -> k
                            c.kind == "off" -> null
                            else -> k.copy(day = c.day, mins = c.mins, place = c.place)
                        }
                    },
                )
            })
        }
    }

    /**
     * The plans to come that are no longer as the page last saw them: gone from
     * the group ("off"), on another day or at another time ("moved"), or at a new
     * place ("place"). Each has words only when it is news to this person: not a
     * plan of their own (they changed it), not one by someone hidden here, not
     * one called off that they had said they can't make, and not one now on a
     * day gone by.
     */
    private fun changes(state: JSONObject, g: Watched): List<Change> {
        if (g.plans.isEmpty()) return emptyList()
        val plans = state.optJSONArray("plans2") ?: return emptyList()
        val today = LocalDateTime.now().minusHours(5).toLocalDate().toString()
        val names = mutableMapOf<String, String>()
        state.optJSONArray("members")?.let { m ->
            for (i in 0 until m.length()) m.optJSONObject(i)?.let { names[it.optString("id")] = it.optString("name") }
        }
        val now = mutableMapOf<String, JSONObject>()
        for (i in 0 until plans.length()) plans.optJSONObject(i)?.let { now[it.optString("id")] = it }
        val out = mutableListOf<Change>()
        for (k in g.plans) {
            if (k.day < today) continue
            val p = now[k.id]
            val day = p?.optString("day") ?: k.day
            val mins = p?.optInt("mins", -1) ?: k.mins
            val place = p?.optString("place") ?: k.place
            val kind = when {
                p == null -> "off"
                day != k.day || mins != k.mins -> "moved"
                place.isNotEmpty() && place != k.place -> "place"
                else -> continue
            }
            val tell = k.by != g.me && k.by !in g.hide && !(kind == "off" && k.out) && day >= today
            val body = if (tell) PlanWords.changeBody(kind, p?.optString("text") ?: k.text, day, mins) else null
            out += Change(k.id, kind, day, mins, place, body?.let { PlanWords.changeTitle(kind, names[k.by]) }, body)
        }
        return out
    }

    /**
     * The group's plans worth a notification: not seen, not mine, not by someone
     * hidden here, not answered by me, made in the last day, and on today's evening or later (an evening lasts
     * until 5 the next morning, as on the page). Each as (id, title, body).
     */
    private fun fresh(state: JSONObject, me: String, seen: Set<String>, hide: Set<String>): List<Triple<String, String, String>> {
        val now = System.currentTimeMillis()
        val today = LocalDateTime.now().minusHours(5).toLocalDate().toString()
        val names = mutableMapOf<String, String>()
        state.optJSONArray("members")?.let { m ->
            for (i in 0 until m.length()) m.optJSONObject(i)?.let { names[it.optString("id")] = it.optString("name") }
        }
        val plans = state.optJSONArray("plans2") ?: return emptyList()
        val out = mutableListOf<Triple<String, String, String>>()
        for (i in 0 until plans.length()) {
            val p = plans.optJSONObject(i) ?: continue
            val id = p.optString("id")
            val by = p.optString("by")
            val at = p.optLong("at")
            val day = p.optString("day")
            if (!ID.matches(id) || id in seen || by == me || by in hide) continue
            if (p.optJSONObject("rsvp")?.has(me) == true) continue
            if (at <= now - DAY_MS || at > now + 10 * 60 * 1000L || day < today) continue
            val name = names[by]?.trim()?.takeIf { it.isNotEmpty() } ?: continue
            val body = PlanWords.body(p.optString("text"), day, p.optInt("mins", -1)) ?: continue
            out += Triple(id, PlanWords.title(name), body)
        }
        return out
    }

    /**
     * The group as the page reads it, or null. Connecting, each read and the
     * whole answer all stop at the deadline; a large answer is refused. (The
     * wake stops waiting at the deadline in any case.)
     */
    private fun fetch(id: String, until: Long): JSONObject? = runCatching {
        val wait = (until - System.currentTimeMillis()).coerceAtMost(5000L).toInt()
        if (wait < 200) return@runCatching null
        val c = URL("$SITE/api/g/$id").openConnection() as HttpURLConnection
        try {
            c.connectTimeout = wait
            c.readTimeout = wait
            c.useCaches = false
            c.setRequestProperty("Accept", "application/json")
            if (c.responseCode != 200) return@runCatching null
            val text = StringBuilder()
            c.inputStream.bufferedReader().use { r ->
                val buf = CharArray(8192)
                while (true) {
                    val n = r.read(buf)
                    if (n < 0) break
                    text.append(buf, 0, n)
                    if (text.length > 1_000_000 || System.currentTimeMillis() > until) return@runCatching null
                }
            }
            JSONObject(text.toString())
        } finally {
            c.disconnect()
        }
    }.getOrNull()

    /** One notification per plan: what is said of a plan later takes the place of what was said before. */
    fun show(context: Context, group: String, plan: String, title: String, body: String, toPlan: Boolean = true): Boolean {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return false
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.plans_channel), NotificationManager.IMPORTANCE_HIGH),
        )
        val id = "plan:$plan".hashCode()
        val open = PendingIntent.getActivity(
            context, id,
            Intent(context, MainActivity::class.java)
                .putExtra(Reminders.EXTRA_OPEN, "/g/$group")
                .apply { if (toPlan) putExtra(EXTRA_PLAN, plan) }
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notice = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_muster)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        return runCatching { manager.notify(id, notice) }.isSuccess
    }

    private data class Watched(val id: String, val me: String, val seen: List<String>, val hide: List<String> = emptyList(), val plans: List<Known> = emptyList())

    /** A plan to come, as the page last saw it. out: its person has said they can't make it. */
    private data class Known(val id: String, val day: String, val mins: Int, val place: String, val text: String, val by: String, val out: Boolean)

    /** What became of one: its day, time and place now, and the words if it is to be said. */
    private data class Change(val id: String, val kind: String, val day: String, val mins: Int, val place: String, val title: String?, val body: String?)

    private fun coming(list: JSONArray?): List<Known> {
        if (list == null) return emptyList()
        val out = mutableListOf<Known>()
        for (i in 0 until list.length()) {
            if (out.size >= COMING) break
            val o = list.optJSONObject(i) ?: continue
            val id = o.optString("id")
            val mins = o.optInt("mins", -1)
            if (!ID.matches(id) || PlanWords.day(o.optString("day")) == null || mins !in 0..1439 || out.any { it.id == id }) continue
            out += Known(id, o.optString("day"), mins, o.optString("place").take(80), o.optString("text").take(80), o.optString("by"), o.optBoolean("out"))
        }
        return out
    }

    private fun ids(list: JSONArray?): List<String> {
        if (list == null) return emptyList()
        val out = LinkedHashSet<String>()
        for (i in 0 until list.length()) list.optString(i).takeIf { ID.matches(it) }?.let { out += it }
        return out.toList().takeLast(SEEN)
    }

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun load(context: Context): List<Watched> = runCatching {
        val all = JSONArray(prefs(context).getString("watch", "[]"))
        (0 until all.length()).mapNotNull { i ->
            val o = all.optJSONObject(i) ?: return@mapNotNull null
            Watched(o.optString("id"), o.optString("me"), ids(o.optJSONArray("seen")), ids(o.optJSONArray("hide")).take(HIDDEN), coming(o.optJSONArray("plans")))
        }.filter { ID.matches(it.id) && ID.matches(it.me) }
    }.getOrDefault(emptyList())

    private fun save(context: Context, list: List<Watched>) = prefs(context).edit {
        putString(
            "watch",
            JSONArray(
                list.map { w ->
                    JSONObject().put("id", w.id).put("me", w.me).put("seen", JSONArray(w.seen)).put("hide", JSONArray(w.hide)).put(
                        "plans",
                        JSONArray(w.plans.map { JSONObject().put("id", it.id).put("day", it.day).put("mins", it.mins).put("place", it.place).put("text", it.text).put("by", it.by).put("out", it.out) }),
                    )
                },
            ).toString(),
        )
    }
}

/** Firebase's side: a new address, or the blank push that says a plan somewhere is new, changed or off. */
class PlanMessages : FirebaseMessagingService() {
    // Firebase 26 says a new address with onRegistered and keeps onNewToken for
    // older ways in; either one goes to the page (the same address twice changes nothing).
    @Suppress("OVERRIDE_DEPRECATION")
    override fun onNewToken(token: String) = Plans.newToken(this, token)

    override fun onRegistered(token: String) = Plans.newToken(this, token)

    override fun onMessageReceived(message: RemoteMessage) {
        if (message.data["w"] == "1") Plans.wake(this)
    }
}
