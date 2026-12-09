package com.matisseduffield.muster.updates

import androidx.activity.ComponentActivity

/**
 * The APK build. Muster is no longer published outside the app stores, and this
 * build never downloads, installs or checks for anything: updates come only
 * from Google Play and the App Store. MainActivity's calls land here and do
 * nothing; the play flavor has the real update prompt under the same name.
 */
@Suppress("UNUSED_PARAMETER")
class AppUpdates(activity: ComponentActivity) {
    fun start(firstCreate: Boolean) = Unit
    fun onResume() = Unit
}
