package com.matisseduffield.muster.updates

import com.matisseduffield.muster.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Whether a newer version is out, for copies installed from GitHub. Each release
 * build publishes a small latest.json to the public muster-releases repo; this
 * reads its version number. The update itself comes from Google Play.
 */
object UpdateManager {
    // The API always returns the current file; raw.githubusercontent.com can
    // serve a copy up to ~5 minutes old, so it is only the fallback (the API
    // allows 60 unauthenticated requests an hour per IP).
    private const val LATEST_API =
        "https://api.github.com/repos/matisseduffield/muster-releases/contents/latest.json"
    private const val LATEST_RAW =
        "https://raw.githubusercontent.com/matisseduffield/muster-releases/main/latest.json"

    /** Reads latest.json, preferring the always-current API. Null if neither source answered. */
    private fun fetchLatest(): String? {
        for ((url, accept) in listOf(LATEST_API to "application/vnd.github.raw+json", LATEST_RAW to "*/*")) {
            val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 10_000
                readTimeout = 15_000
                useCaches = false
                setRequestProperty("Accept", accept)
            }
            try {
                if (conn.responseCode == 200) return conn.inputStream.bufferedReader().readText()
            } catch (_: Exception) {
                // try the next source
            } finally {
                conn.disconnect()
            }
        }
        return null
    }

    /** The newer version's code, or null when this is the newest or the check failed. */
    suspend fun newerVersion(): Int? = withContext(Dispatchers.IO) {
        try {
            val code = JSONObject(fetchLatest() ?: return@withContext null).getInt("versionCode")
            code.takeIf { it > BuildConfig.VERSION_CODE }
        } catch (_: Exception) {
            null
        }
    }
}
