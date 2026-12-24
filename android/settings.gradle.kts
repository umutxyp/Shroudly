pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        // Google's copy of Maven Central, asked first: GitHub's runners now and
        // then get nothing from Maven Central itself, and Gradle does not go
        // on to the next source after such a failure (v2.7.16's release).
        maven("https://maven-central.storage-download.googleapis.com/maven2")
        mavenCentral()
        // A second source for plugins (their markers and the Kotlin Gradle
        // plugin): a CI runner that cannot get one from Maven Central gets
        // it here (Tests, 2026-12-22 and 23: "could not resolve plugin
        // artifact org.jetbrains.kotlin.android...2.4.20" run after run).
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        maven("https://maven-central.storage-download.googleapis.com/maven2")
        mavenCentral()
    }
}

rootProject.name = "Shroudly"
include(":app")
