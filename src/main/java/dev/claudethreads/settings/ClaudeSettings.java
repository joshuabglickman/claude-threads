package dev.claudethreads.settings;

import com.intellij.execution.configurations.PathEnvironmentVariableUtil;
import com.intellij.openapi.Disposable;
import com.intellij.openapi.util.Disposer;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.components.PersistentStateComponent;
import com.intellij.openapi.components.State;
import com.intellij.openapi.components.Storage;
import com.intellij.openapi.util.SystemInfo;
import com.intellij.openapi.util.text.StringUtil;
import org.jetbrains.annotations.NotNull;

import java.io.File;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

@State(name = "ClaudeThreadsSettings", storages = @Storage("claude-threads.xml"))
public final class ClaudeSettings implements PersistentStateComponent<ClaudeSettings.Data> {

    public static final class Data {
        public String cliPath = "";
        public String defaultModel = "";
        public String defaultPermissionMode = "acceptEdits";
        public String extraArgs = "";
        public boolean refreshFilesAfterTurn = true;
        /** Zoom of the panel in percent; 0 = automatic (see webview/src/zoom.ts). */
        public int zoom = 0;
        /** Font of the panel's text; empty = the IDE's font. */
        public String fontFamily = "";
        /** Text size in px; 0 = the IDE's size. */
        public int fontSize = 0;
    }

    private Data data = new Data();
    private final List<Runnable> changeListeners = new CopyOnWriteArrayList<>();

    public static ClaudeSettings getInstance() {
        return ApplicationManager.getApplication().getService(ClaudeSettings.class);
    }

    /** Called after the settings page applies changes, until {@code parent} is disposed. */
    public void addChangeListener(Runnable listener, Disposable parent) {
        changeListeners.add(listener);
        Disposer.register(parent, () -> changeListeners.remove(listener));
    }

    /** Stores the zoom chosen in a panel and applies it to the panels of all open projects. */
    public void setZoom(int zoom) {
        data.zoom = zoom;
        fireChanged();
    }

    void fireChanged() {
        for (Runnable l : changeListeners) l.run();
    }

    public Data data() {
        return data;
    }

    @Override
    public @NotNull Data getState() {
        return data;
    }

    @Override
    public void loadState(@NotNull Data state) {
        data = state;
    }

    /** The configured CLI path, or the first `claude` found on PATH or in its usual install locations. */
    public String resolveCliPath() {
        if (!StringUtil.isEmptyOrSpaces(data.cliPath)) return data.cliPath.trim();
        File onPath;
        if (SystemInfo.isWindows) {
            String found = PathEnvironmentVariableUtil.findExecutableInWindowsPath("claude", null);
            onPath = found == null ? null : new File(found);
        } else {
            onPath = PathEnvironmentVariableUtil.findInPath("claude");
        }
        if (onPath != null && onPath.isFile()) return onPath.getAbsolutePath();
        String home = System.getProperty("user.home");
        String appData = System.getenv("APPDATA");
        String[] candidates = {
                home + "/.local/bin/claude.exe",
                home + "/.local/bin/claude",
                home + "/.claude/local/claude",
                home + "/.claude/local/claude.exe",
                appData == null ? null : appData + "/npm/claude.cmd",
                "/opt/homebrew/bin/claude",
                "/usr/local/bin/claude",
        };
        for (String c : candidates) {
            if (c != null && new File(c).isFile()) return c;
        }
        return "claude";
    }
}
