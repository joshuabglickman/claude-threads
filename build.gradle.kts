import org.jetbrains.intellij.platform.gradle.IntelliJPlatformType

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
    intellijPlatform {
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

// ---------------------------------------------------------------------------------------------------- shared web UI
// The chat UI lives in webview/ (TypeScript) and is shared with the VS Code extension in vscode/. Build it with npm
// and put webview.js / webview.css into the plugin jar under /webview.

val isWindows = System.getProperty("os.name").lowercase().contains("windows")
val npm = if (isWindows) "npm.cmd" else "npm"
val webviewDir = layout.projectDirectory.dir("webview")

val npmInstall by tasks.registering(Exec::class) {
    description = "Installs the npm dependencies of the shared web UI."
    workingDir = projectDir
    commandLine(npm, "install", "--no-audit", "--no-fund")
    inputs.files("package.json", "webview/package.json", "vscode/package.json")
    outputs.file("node_modules/.package-lock.json") // npm rewrites this on every install
}

val buildWebview by tasks.registering(Exec::class) {
    description = "Bundles the shared web UI (webview/) with esbuild."
    dependsOn(npmInstall)
    workingDir = webviewDir.asFile
    commandLine(npm, "run", "build")
    inputs.dir(webviewDir.dir("src"))
    inputs.file(webviewDir.file("build.mjs"))
    outputs.dir(webviewDir.dir("dist"))
}

tasks.processResources {
    dependsOn(buildWebview)
    from(webviewDir.dir("dist")) {
        include("webview.js", "webview.css")
        into("webview")
    }
}
