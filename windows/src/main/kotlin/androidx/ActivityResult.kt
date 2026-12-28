@file:Suppress("UNUSED_PARAMETER")
package androidx.activity.result.contract

import android.net.Uri
import com.restopos.windows.Pick

// What the till asks Android for and gets an answer to later, asked of Windows.
abstract class ActivityResultContract<I, O> { abstract fun ask(input: I): O }

class ActivityResultContracts {
    // Windows has nothing to allow
    class RequestPermission : ActivityResultContract<String, Boolean>() { override fun ask(input: String) = true }
    class CreateDocument(private val kind: String) : ActivityResultContract<String, Uri?>() { override fun ask(input: String) = Pick.save(input) }
    class OpenDocument : ActivityResultContract<Array<String>, Uri?>() { override fun ask(input: Array<String>) = Pick.open(input.firstOrNull() ?: "*/*") }
    class GetContent : ActivityResultContract<String, Uri?>() { override fun ask(input: String) = Pick.open(input) }
}
