import org.jetbrains.intellij.platform.gradle.IntelliJPlatformType
import org.jetbrains.intellij.platform.gradle.TestFrameworkType

plugins {
    id("java")
    id("org.jetbrains.intellij.platform") version "2.20.1"
}

group = "io.github.joshuabglickman"

// Version = <major.minor>.<number of commits>, so it goes up automatically with every commit.
// Bump versionBase in gradle.properties for a new major/minor line. CI must check out full history (fetch-depth: 0).
val commitCount: String = providers.exec {
    commandLine("git", "rev-list", "--count", "HEAD")
    isIgnoreExitValue = true
}.standardOutput.asText.map { it.trim() }.getOrElse("").ifBlank { "0" }
version = "${providers.gradleProperty("versionBase").get()}.$commitCount"

val localIdePath: String? = providers.gradleProperty("localIdePath").orNull?.takeIf { it.isNotBlank() && file(it).exists() }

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
        testFramework(TestFrameworkType.Platform)
        pluginVerifier()
        if (localIdePath != null) {
            local(localIdePath)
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
        id = "io.github.joshuabglickman.claude-code-threads"
        name = "Threads for Claude Code"
        version = project.version.toString()
        changeNotes = providers.provider {
            "Version ${project.version}. See the <a href=\"https://github.com/joshuabglickman/claude-threads/commits/master\">commit history</a> for changes."
        }
        ideaVersion {
            sinceBuild = "242"
            untilBuild = provider { null }
        }
    }
    signing {
        certificateChain = providers.environmentVariable("CERTIFICATE_CHAIN")
        privateKey = providers.environmentVariable("PRIVATE_KEY")
        password = providers.environmentVariable("PRIVATE_KEY_PASSWORD")
    }
    publishing {
        token = providers.environmentVariable("PUBLISH_TOKEN")
    }
    pluginVerification {
        ides {
            // Oldest supported (since-build 242), a middle release, and the newest stable release.
            if (localIdePath != null) local(localIdePath) else create(IntelliJPlatformType.IntellijIdeaUltimate, "2024.2.6")
            create(IntelliJPlatformType.IntellijIdeaUltimate, "2025.3.6.3")
            create(IntelliJPlatformType.IntellijIdeaUltimate, "2026.2.5.1")
        }
    }
}

tasks.test {
    // The UI smoke test runs real Claude processes; only run it when asked: ./gradlew test -PliveClaude
    onlyIf { project.hasProperty("liveClaude") }
    systemProperty("claudeThreads.screenshotDir", layout.buildDirectory.dir("screenshots").get().asFile.absolutePath)
}
