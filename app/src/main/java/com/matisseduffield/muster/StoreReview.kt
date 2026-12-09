package com.matisseduffield.muster

import android.app.Activity
import android.content.Context
import com.google.android.play.core.review.ReviewManagerFactory

/**
 * Google Play's own review sheet. The page decides when Muster has seen real
 * use and asks; this keeps to once in four months whatever the page says, and
 * Play itself decides whether the sheet shows at all. Nothing comes back:
 * the app never learns whether a review was left.
 */
object StoreReview {
    private const val GAP_MS = 120L * 24 * 60 * 60 * 1000

    fun ask(activity: Activity) {
        val prefs = activity.getSharedPreferences("review", Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        if (now - prefs.getLong("askedAt", 0L) < GAP_MS) return
        prefs.edit().putLong("askedAt", now).apply()
        runCatching {
            val manager = ReviewManagerFactory.create(activity)
            manager.requestReviewFlow().addOnCompleteListener { task ->
                if (task.isSuccessful && !activity.isFinishing) runCatching { manager.launchReviewFlow(activity, task.result) }
            }
        }
    }
}
