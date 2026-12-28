import java.io.File

// The Android till's source, copied and edited for Windows.
//
//   edits/skip.txt        files of the Android till Windows has its own of
//   edits/skip-tests.txt  tests of what is not in this program (the MRA)
//   edits/*.edit          edits to one file each: the file's path on the first
//                         line, then blocks of <<<<, the text there is, ====,
//                         the text in its place, >>>>
//   edits/imports.txt     names of Compose's own that Windows has another of
//   edits/words.txt       what the till says of the tablet, said of a computer:
//                         a line "path|words as they are|words here", applied to
//                         one file; every other "tablet" in a text the till shows
//                         becomes "computer" by itself, unless its line is
//                         listed with nothing after the second bar
class WindowsEdits(private val dir: File) {
    // the word itself, not a name such as tablet_mark
    private val TABLET = Regex("(?<![A-Za-z0-9_])[Tt]ablet(?=(s|'s)?(?![A-Za-z0-9_]))")
    private fun lines(name: String) = File(dir, name).takeIf { it.isFile }?.readLines().orEmpty().map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("#") }

    private class Edit(val path: String, val from: String, val to: String)
    private fun edits(): List<Edit> = dir.listFiles { f -> f.name.endsWith(".edit") }.orEmpty().sortedBy { it.name }.flatMap { f ->
        val text = f.readText().replace("\r\n", "\n")
        val path = text.lineSequence().first().trim()
        Regex("(?s)<<<<\n(.*?)\n====\n(.*?)\n?>>>>").findAll(text).map { Edit(path, it.groupValues[1], it.groupValues[2]) }.toList()
    }

    private class Words(val path: String, val from: String, val to: String?)
    private fun words() = lines("words.txt").map { l -> l.split('|').let { Words(it[0].trim(), it[1], it.getOrNull(2)?.takeIf { t -> t.isNotEmpty() }) } }

    fun take(from: File, to: File) {
        val skip = lines("skip.txt").toSet()
        val all = edits()
        val words = words()
        val imports = lines("imports.txt").map { it.substringBefore('|') to it.substringAfter('|') }
        val unmet = ArrayList<String>()
        to.deleteRecursively()
        val seen = HashSet<String>()
        from.walkTopDown().filter { it.isFile && it.extension == "kt" }.forEach { f ->
            val path = f.relativeTo(from).invariantSeparatorsPath.removePrefix("com/restopos/")
            seen += path
            if (path in skip) return@forEach
            var text = f.readText().replace("\r\n", "\n")
            for (e in all) if (e.path == path) {
                val at = text.indexOf(e.from)
                if (at < 0) unmet += "$path: ${e.from.lines().first().trim()}" else text = text.replace(e.from, e.to)
            }
            for ((a, b) in imports) text = text.replace("import $a\n", "import $b\n")
            text = say(path, text, words.filter { it.path == path }, unmet)
            File(to, "com/restopos/$path").apply { parentFile.mkdirs() }.writeText(text)
        }
        (skip + all.map { it.path } + words.map { it.path }).filter { it !in seen }.forEach { unmet += "$it is no longer in the Android till" }
        check(unmet.isEmpty()) { "The Android till changed under these edits (windows/edits):\n  " + unmet.distinct().joinToString("\n  ") }
    }

    private fun say(path: String, source: String, words: List<Words>, unmet: MutableList<String>): String {
        val left = words.toMutableSet()
        val out = source.lines().joinToString("\n") { line ->
            if (line.trimStart().startsWith("//")) return@joinToString line
            val mine = words.filter { line.contains(it.from) }
            left -= mine.toSet()
            if (mine.isNotEmpty()) mine.fold(line) { l, w -> if (w.to == null) l else l.replace(w.from, w.to) }
            else if (line.contains("ablet")) inStrings(line) else line
        }
        left.forEach { unmet += "$path: the words \"${it.from}\"" }
        return out
    }

    // only inside quotes: a name in the code stays what it is
    private fun inStrings(line: String): String {
        val out = StringBuilder()
        var quoted = false
        var i = 0
        val run = StringBuilder()
        fun flush() { out.append(if (quoted) run.toString().replace(TABLET) { if (it.value == "Tablet") "Computer" else "computer" } else run); run.setLength(0) }
        while (i < line.length) {
            val c = line[i]
            if (c == '\\' && quoted && i + 1 < line.length) { run.append(c).append(line[i + 1]); i += 2; continue }
            if (c == '"') { flush(); out.append(c); quoted = !quoted; i++; continue }
            if (!quoted && c == '/' && line.getOrNull(i + 1) == '/') { run.append(line, i, line.length); break }
            run.append(c); i++
        }
        flush()
        return out.toString()
    }

    fun tests(from: File, to: File) {
        val skip = lines("skip-tests.txt").toSet()
        val said = words() // a test says the till's words too, whichever file they are of
        to.deleteRecursively()
        from.walkTopDown().filter { it.isFile && it.extension == "kt" }.forEach { f ->
            val path = f.relativeTo(from).invariantSeparatorsPath.removePrefix("com/restopos/")
            if (path in skip) return@forEach
            File(to, "com/restopos/$path").apply { parentFile.mkdirs() }.writeText(say(path, f.readText().replace("\r\n", "\n"), said, ArrayList()))
        }
    }

    // The made-up shop and restaurant the Android till's debug build fills an
    // emulator with, for the tests here: DemoReceiver's own seed().
    fun demo(from: File, to: File) {
        val text = from.readText().replace("\r\n", "\n")
        fun at(mark: String) = text.indexOf(mark).also { check(it >= 0) { "DemoReceiver changed: \"$mark\" is not in it" } }
        val names = text.lines().filter { it.startsWith("import ") && "hilt" !in it && "BroadcastReceiver" !in it && "util.Log" !in it && "content.Intent" !in it }
        val body = text.substring(at("    private fun JsonElement.str("), at("    private companion object"))
            .replace("private suspend fun seed(", "suspend fun seed(")
            .replace("context.assets.open(\"demo-shop.json\")", "DemoShop::class.java.classLoader.getResourceAsStream(\"demo-shop.json\")!!")
        File(to, "com/restopos/windows/DemoShop.kt").apply { parentFile.mkdirs() }
            .writeText("package com.restopos.windows\n\n" + names.joinToString("\n") + "\n\nobject DemoShop {\n" + body + "}\n")
    }
}
