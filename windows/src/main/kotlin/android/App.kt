@file:Suppress("UNUSED_PARAMETER")
package android.app

import android.content.Context
import android.content.Intent

class PendingIntent private constructor() {
    companion object {
        const val FLAG_MUTABLE = 0
        fun getBroadcast(context: Context, code: Int, intent: Intent, flags: Int) = PendingIntent()
    }
}
