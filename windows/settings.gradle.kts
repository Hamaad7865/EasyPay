// The EasyPay till for Windows. A Gradle build of its own, so that nothing
// here can change how the Android till is built; it takes the Android till's
// source from ../android as it stands and compiles it for Windows (README.md).
pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories { google(); mavenCentral() }
    versionCatalogs { create("libs") { from(files("../android/gradle/libs.versions.toml")) } }
}
rootProject.name = "EasyPayTill"
