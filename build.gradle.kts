plugins {
    id("java")
    id("org.jetbrains.intellij.platform") version "2.20.1"
}

group = "dev.claudethreads"
// Version = <major.minor>.<number of commits>, so it goes up automatically with every commit.
// Bump versionBase in gradle.properties for a new major/minor line.
val commitCount: String = providers.exec {
    commandLine("git", "rev-list", "--count", "HEAD")
    isIgnoreExitValue = true
}.standardOutput.asText.map { it.trim() }.getOrElse("").ifBlank { "0" }
version = "${providers.gradleProperty("versionBase").get()}.$commitCount"

repositories {
    mavenCentral()
    intellijPlatform {
        defaultRepositories()
    }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    // The platform test framework is compiled against JUnit 5's API, so it must be on the test runtime classpath.
    testRuntimeOnly("org.junit.jupiter:junit-jupiter-api:5.10.2")
    intellijPlatform {
        testFramework(org.jetbrains.intellij.platform.gradle.TestFrameworkType.Platform)
        val localPath = providers.gradleProperty("localIdePath").orNull
        if (!localPath.isNullOrBlank() && file(localPath).exists()) {
            local(localPath)
        } else {
            create("IC", providers.gradleProperty("platformVersion").get())
        }
    }
}

tasks.withType<JavaCompile>().configureEach {
    options.release.set(21)
    options.encoding = "UTF-8"
}

intellijPlatform {
    instrumentCode = false
    buildSearchableOptions = false
    pluginConfiguration {
        id = "dev.claudethreads"
        name = "Claude Threads"
        version = project.version.toString()
        ideaVersion {
            sinceBuild = "242"
            untilBuild = provider { null }
        }
    }
}

tasks.test {
    // The UI smoke test runs real Claude processes; only run it when asked: ./gradlew test -PliveClaude
    onlyIf { project.hasProperty("liveClaude") }
    systemProperty("claudeThreads.screenshotDir", layout.buildDirectory.dir("screenshots").get().asFile.absolutePath)
}
