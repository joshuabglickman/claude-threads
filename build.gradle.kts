import org.jetbrains.intellij.platform.gradle.IntelliJPlatformType

plugins {
    id("java")
    id("org.jetbrains.intellij.platform") version "2.20.1"
}

group = "io.github.joshuabglickman"

// Version = <major.minor>.<commits since versionBase last changed>: it goes up with every commit and resets to .0
// when versionBase in gradle.properties is bumped. Computed by scripts/version.mjs, shared with the VS Code package.
// CI must check out full history (fetch-depth: 0).
version = providers.exec {
    commandLine(if (System.getProperty("os.name").lowercase().contains("windows")) "node.exe" else "node", "scripts/version.mjs")
    isIgnoreExitValue = true
}.standardOutput.asText.map { it.trim() }.getOrElse("").ifBlank { "${providers.gradleProperty("versionBase").get()}.0" }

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
        // "What's New": the newest section of CHANGELOG.md, converted to simple HTML.
        changeNotes = providers.fileContents(layout.projectDirectory.file("CHANGELOG.md")).asText.map { md ->
            val section = md.split(Regex("(?m)^## ")).drop(1).firstOrNull().orEmpty().lines()
            fun inline(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                .replace(Regex("\\*\\*(.+?)\\*\\*"), "<b>$1</b>").replace(Regex("`(.+?)`"), "<code>$1</code>")
            val items = section.drop(1).filter { it.startsWith("- ") }.joinToString("") { "<li>${inline(it.removePrefix("- "))}</li>" }
            "<p>Version ${inline(section.firstOrNull().orEmpty().trim())}</p><ul>$items</ul>" +
                "<p>See the <a href=\"https://github.com/joshuabglickman/claude-threads/blob/master/CHANGELOG.md\">full changelog</a>.</p>"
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
