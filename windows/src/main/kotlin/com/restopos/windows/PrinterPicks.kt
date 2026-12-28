package com.restopos.windows

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.background
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.restopos.core.ui.T
import com.restopos.core.ui.V
import com.restopos.core.ui.VI
import com.restopos.core.ui.VIcon
import com.restopos.core.ui.quietTap
import com.restopos.feature.settings.Heading
import com.restopos.feature.settings.Note
import com.restopos.feature.settings.Panel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

// Which of Windows' printers the receipts come out of. A tablet has one
// printer on its cable; a computer may have the office's laser as well.
@Composable
fun ReceiptPrinterPanel() {
    Heading("The receipt printer on this computer")
    Panel { ReceiptPrinterPicks() }
    Note("The till finds a receipt printer by itself. Pick one if it takes the wrong one, or finds none. Add a printer in Windows first, under Printers & scanners.")
}

@Composable
fun ReceiptPrinterPicks() {
    val chosen by WindowsPrinters.chosen.collectAsState()
    val seen by produceState(emptyList<WindowsPrinter>()) {
        while (true) { value = withContext(Dispatchers.IO) { WindowsPrinters.all() }; delay(3000) }
    }
    val rows = listOf("" to "Found by the till itself") +
        seen.map { it.name to it.name + if (it.offline) " (switched off)" else "" } +
        listOfNotNull(chosen.takeIf { c -> c.isNotEmpty() && seen.none { it.name == c } }?.let { it to "$it (not on this computer now)" })
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        rows.forEach { (name, words) ->
            val on = name == chosen
            Row(
                Modifier.fillMaxWidth().height(44.dp).clip(RoundedCornerShape(11.dp)).background(if (on) V.Key else Color.Transparent)
                    .quietTap { WindowsPrinters.choose(name) }.padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                T(words, 14.sp, if (on) 700 else 500, if (on) V.Text else V.Text2, Modifier.weight(1f))
                if (on) VIcon(VI.Check, 16.dp, V.Blue, 2.6f)
            }
        }
    }
}
