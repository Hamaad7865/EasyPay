import org.jetbrains.compose.desktop.application.dsl.TargetFormat
import java.util.Properties
import java.util.UUID

plugins {
    id("org.jetbrains.kotlin.jvm") version "2.2.20"
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ksp)
    id("org.jetbrains.compose") version "1.9.3"
}

// The same endpoints as the Android till, from the same place: -PfunctionUrl=...
// on the command line, else windows/local.properties, else android/local.properties.
// None of those files is ever committed.
val localProps = Properties().apply {
    listOf(file("../android/local.properties"), file("local.properties")).filter { it.exists() }
        .forEach { f -> f.inputStream().use { load(it) } }
}
fun endpoint(key: String): String = ((project.findProperty(key) as String?) ?: localProps.getProperty(key) ?: "").trim()

// The version is the Android till's own: this program is that till.
val androidBuild = file("../android/app/build.gradle.kts").readText()
val tillCode = Regex("versionCode = (\\d+)").find(androidBuild)!!.groupValues[1]
val tillVersion = Regex("versionName = \"([^\"]+)\"").find(androidBuild)!!.groupValues[1]

// ---- the Android till's source, made ready for Windows ----
// Copied into build/ on every build, less the files Windows has its own of
// (src/main/kotlin, under the same names), with the few edits listed in
// WindowsEdits. An edit whose text is no longer in the Android source stops
// the build, so a change over there is never quietly lost here.
val tillSource = layout.buildDirectory.dir("till-src")
val takeTill = tasks.register("takeTill") {
    val from = file("../android/app/src/main/java")
    val edits = file("edits")
    inputs.dir(from); inputs.dir(edits)
    outputs.dir(tillSource)
    doLast { WindowsEdits(edits).take(from, tillSource.get().asFile) }
}
val tillTests = layout.buildDirectory.dir("till-test")
val takeTests = tasks.register("takeTests") {
    val from = file("../android/app/src/test/java")
    val demo = file("../android/app/src/debug/java/com/restopos/debug/DemoReceiver.kt")
    val edits = file("edits")
    inputs.dir(from); inputs.file(demo); inputs.dir(edits)
    outputs.dir(tillTests)
    doLast { WindowsEdits(edits).apply { tests(from, tillTests.get().asFile); demo(demo, tillTests.get().asFile) } }
}

// -PtryName=...: the same program under another name, with its own folder, data and place in Windows' list, so
// that an update can be tried on a computer whose real till is not to be touched. -PtryCode and -PtryVersion say
// which build it is (README.md, "Its own update").
val tryName = findProperty("tryName") as String?
val program = tryName ?: "EasyPay Till"
val code = findProperty("tryCode") as String? ?: tillCode
val version = findProperty("tryVersion") as String? ?: tillVersion

val buildConfig = layout.buildDirectory.dir("build-config")
val writeBuildConfig = tasks.register("writeBuildConfig") {
    val debug = !project.hasProperty("release")
    val values = listOf("functionUrl", "authUrl", "backOfficeUrl", "relayUrl", "mailUrl").map { endpoint(it) }
    inputs.property("values", values + code + version + program + debug.toString())
    outputs.dir(buildConfig)
    doLast {
        val (function, auth, office, relay, mail) = values
        buildConfig.get().file("com/restopos/app/BuildConfig.kt").asFile.apply { parentFile.mkdirs() }.writeText(
            """
            package com.restopos.app
            object BuildConfig {
                const val DEBUG = $debug
                const val VERSION_CODE = $code
                const val VERSION_NAME = "$version"
                const val PROGRAM = "$program"
                const val FUNCTION_URL = "$function"
                const val AUTH_URL = "$auth"
                const val BACK_OFFICE_URL = "$office"
                const val RELAY_URL = "$relay"
                const val MAIL_URL = "$mail"
            }
            """.trimIndent() + "\n",
        )
    }
}

kotlin {
    jvmToolchain(17)
    compilerOptions { optIn.add("androidx.compose.ui.ExperimentalComposeUiApi"); freeCompilerArgs.add("-Xwhen-guards") }
    sourceSets["main"].kotlin.srcDirs(takeTill, writeBuildConfig)
    sourceSets["test"].kotlin.srcDir(takeTests)
}
// the pictures the screens use, from the Android till
sourceSets["main"].resources.srcDir("../android/app/src/main/res/drawable-nodpi")
sourceSets["test"].resources.srcDirs("../android/app/src/test/resources", "../android/app/src/debug/assets")

ksp { arg("room.schemaLocation", layout.buildDirectory.dir("schemas").get().asFile.path) }

dependencies {
    implementation(compose.desktop.windows_x64)
    implementation("org.jetbrains.compose.material3:material3:1.9.0")
    implementation("org.jetbrains.compose.material:material-icons-core:1.7.3")
    implementation("org.jetbrains.androidx.lifecycle:lifecycle-viewmodel-compose:2.9.5")
    implementation("org.jetbrains.androidx.lifecycle:lifecycle-runtime-compose:2.9.5")
    implementation("org.jetbrains.androidx.navigation:navigation-compose:2.9.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-swing:1.10.2")
    implementation(libs.room.runtime)
    implementation("androidx.sqlite:sqlite-bundled:2.6.1")
    ksp(libs.room.compiler)
    implementation("androidx.datastore:datastore-preferences:1.1.7")
    implementation(libs.kotlinx.serialization)
    implementation(libs.ktor.client.core)
    implementation(libs.ktor.client.okhttp)
    implementation(libs.ktor.content.negotiation)
    implementation(libs.ktor.serialization.json)
    implementation(libs.zxing.core)
    implementation("javax.inject:javax.inject:1")
    // Windows itself: its printers, its sealed storage (DPAPI)
    implementation("net.java.dev.jna:jna-platform:5.17.0")
    // a pole display on a serial or USB-serial port, a Bluetooth printer's port
    implementation("com.fazecast:jSerialComm:2.11.2")
    testImplementation(libs.junit)
    testImplementation(compose.desktop.uiTestJUnit4)
}

tasks.test {
    useJUnit()
    maxHeapSize = "2g"
    workingDir = file("../android/app") // the Android till's tests read the examples from there
    maxParallelForks = 3
    systemProperty("easypay.data", layout.buildDirectory.dir("test-data").get().asFile.path)
    systemProperty("easypay.shots", layout.buildDirectory.dir("shots").get().asFile.path)
}

compose.desktop {
    application {
        mainClass = "com.restopos.app.WindowsMainKt"
        jvmArgs += listOf("-Xmx1024m", "-Dfile.encoding=UTF-8")
        nativeDistributions {
            // -Pout=folder: built beside a till that is open, whose files cannot be written over
            (findProperty("out") as String?)?.let { outputBaseDir.set(layout.projectDirectory.dir(it)) }
            targetFormats(TargetFormat.Msi, TargetFormat.Exe)
            packageName = program
            // Windows Installer takes no 0.x, and refuses a version lower than the one installed: always one more
            // than the till's own first number, so that 1.0.0 (2.0.0 here) still goes over 0.9.x (1.9.x)
            packageVersion = version.split('.', limit = 2).let { "${it[0].toInt() + 1}.${it[1]}" }
            description = "EasyPay Till"
            vendor = "EasyPay"
            includeAllModules = true
            windows {
                menu = true
                shortcut = true
                perUserInstall = true
                menuGroup = "EasyPay"
                // what makes an installer an update of the one before it: never to be changed
                upgradeUuid = if (tryName == null) "6f1d1f0e-3c0b-4a3e-9b53-7d8a1f2f5c11" else UUID.nameUUIDFromBytes(program.toByteArray()).toString()
                iconFile.set(file("easypay.ico"))
            }
        }
    }
}
