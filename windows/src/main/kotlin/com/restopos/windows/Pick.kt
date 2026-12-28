package com.restopos.windows

import android.net.Uri
import java.awt.FileDialog
import java.awt.Frame
import java.io.File

// Windows's own dialogs for a file to open and a place to save one.
object Pick {
    var over: Frame? = null
    // a test answers in the person's place
    var answer: ((name: String?) -> File?)? = null

    fun open(kind: String): Uri? {
        answer?.let { return it(null)?.let(Uri::fromFile) }
        val d = FileDialog(over, "Choose a file", FileDialog.LOAD)
        if (kind.startsWith("image")) d.file = "*.jpg;*.jpeg;*.png;*.webp;*.bmp;*.gif"
        d.isVisible = true
        return d.files.firstOrNull()?.let(Uri::fromFile)
    }

    fun save(name: String): Uri? {
        answer?.let { return it(name)?.let(Uri::fromFile) }
        val d = FileDialog(over, "Save as", FileDialog.SAVE)
        d.file = name
        d.isVisible = true
        var file = d.files.firstOrNull() ?: return null
        // the ending is what the till finds a backup by
        val ending = "." + name.substringAfterLast('.')
        if (!file.name.endsWith(ending, true)) file = File(file.path + ending)
        return Uri.fromFile(file)
    }
}
