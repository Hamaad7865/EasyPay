package androidx.activity.compose

import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import com.restopos.windows.Keys

// Android's back is the Escape key here, and the mouse's own back button: the
// newest handler that is on gets it (Keys.back).
@Composable
fun BackHandler(enabled: Boolean = true, onBack: () -> Unit) {
    val now by rememberUpdatedState(onBack)
    val one = remember { Keys.Back { now() } }
    SideEffect { one.on = enabled }
    DisposableEffect(one) { Keys.backs += one; onDispose { Keys.backs -= one } }
}

class ManagedActivityResultLauncher<I, O>(private val contract: ActivityResultContract<I, O>, private val answer: (O) -> Unit) {
    // Windows's own "open" and "save as": asked once the click that asked is over
    fun launch(input: I) = javax.swing.SwingUtilities.invokeLater { answer(contract.ask(input)) }
}

@Composable
fun <I, O> rememberLauncherForActivityResult(contract: ActivityResultContract<I, O>, onResult: (O) -> Unit): ManagedActivityResultLauncher<I, O> {
    val now by rememberUpdatedState(onResult)
    return remember { ManagedActivityResultLauncher(contract) { now(it) } }
}
