package dev.claudethreads.ui;

import com.google.gson.*;
import com.intellij.diff.DiffContentFactory;
import com.intellij.diff.DiffManager;
import com.intellij.diff.requests.SimpleDiffRequest;
import com.intellij.ide.BrowserUtil;
import com.intellij.ide.ui.LafManagerListener;
import com.intellij.openapi.Disposable;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ModalityState;
import com.intellij.openapi.diagnostic.Logger;
import com.intellij.openapi.fileEditor.FileDocumentManager;
import com.intellij.openapi.fileEditor.FileEditorManager;
import com.intellij.openapi.ide.CopyPasteManager;
import com.intellij.openapi.options.ShowSettingsUtil;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.project.ProjectUtil;
import com.intellij.openapi.util.Disposer;
import com.intellij.openapi.vfs.LocalFileSystem;
import com.intellij.openapi.vfs.VfsUtil;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.ui.jcef.JBCefBrowser;
import com.intellij.ui.jcef.JBCefBrowserBase;
import com.intellij.ui.jcef.JBCefJSQuery;
import dev.claudethreads.ProcessBridge;
import dev.claudethreads.ThreadManager;
import dev.claudethreads.settings.ClaudeSettings;
import dev.claudethreads.settings.ClaudeSettingsConfigurable;

import javax.swing.*;
import java.awt.*;
import java.awt.datatransfer.StringSelection;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Tool window content: the shared web UI (webview/) in an embedded Chromium (JCEF). The page owns the threads; this
 * class implements the host side of webview/src/protocol.ts: processes, storage, settings and IDE actions.
 */
public final class WebviewPanel extends JPanel implements Disposable {
    private static final Logger LOG = Logger.getInstance(WebviewPanel.class);
    private static final Gson GSON = new Gson();

    private final Project project;
    private final JBCefBrowser browser;
    private final JBCefJSQuery query;
    private final ProcessBridge processes;
    private final List<String> pending = new ArrayList<>();
    private boolean ready;

    public WebviewPanel(Project project) {
        super(new BorderLayout());
        this.project = project;
        browser = JBCefBrowser.createBuilder().build();
        query = JBCefJSQuery.create((JBCefBrowserBase) browser);
        processes = new ProcessBridge(this::post);
        Disposer.register(this, browser);
        Disposer.register(this, query); // disposed before the browser (reverse registration order)
        Disposer.register(this, processes);

        query.addHandler(json -> {
            try {
                handle(JsonParser.parseString(json).getAsJsonObject());
            } catch (Exception e) {
                LOG.warn("Bad message from the Claude Threads UI: " + json, e);
            }
            return null;
        });
        add(browser.getComponent(), BorderLayout.CENTER);
        browser.loadHTML(html());

        ThreadManager.getInstance(project).setInputSink(text -> {
            JsonObject m = new JsonObject();
            m.addProperty("type", "insertText");
            m.addProperty("text", text);
            post(m);
        });
        Disposer.register(this, () -> ThreadManager.getInstance(project).setInputSink(null));
        ApplicationManager.getApplication().getMessageBus().connect(this)
                .subscribe(LafManagerListener.TOPIC, (LafManagerListener) source -> {
                    JsonObject m = new JsonObject();
                    m.addProperty("type", "theme");
                    m.add("vars", GSON.toJsonTree(Theme.cssVariables()));
                    post(m);
                });
        ClaudeSettings.getInstance().addChangeListener(() -> {
            JsonObject m = new JsonObject();
            m.addProperty("type", "settings");
            m.add("settings", settingsJson());
            post(m);
        }, this);
    }

    // ------------------------------------------------------------------------------------------------ page

    private String html() {
        String js = resource("/webview/webview.js").replace("</script", "<\\/script");
        String css = resource("/webview/webview.css");
        StringBuilder vars = new StringBuilder(":root{");
        for (Map.Entry<String, String> e : Theme.cssVariables().entrySet()) {
            vars.append(e.getKey()).append(':').append(e.getValue()).append(';');
        }
        vars.append('}');
        return "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"UTF-8\">"
                + "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">"
                + "<style>" + css + "</style><style>" + vars + "</style><title>Claude Threads</title></head>"
                + "<body><div id=\"app\"></div>"
                + "<script>window.__claudeThreadsPost = function (msg) { " + query.inject("msg") + " };</script>"
                + "<script>" + js + "</script></body></html>";
    }

    private static String resource(String path) {
        try (InputStream in = WebviewPanel.class.getResourceAsStream(path)) {
            if (in == null) throw new IllegalStateException("Missing " + path + ": the web UI was not built into the plugin");
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    /** Sends a message to the page; messages sent before the page is ready are queued. Callable from any thread. */
    private void post(JsonObject msg) {
        String js = "window.__claudeThreadsReceive && window.__claudeThreadsReceive(" + GSON.toJson(msg) + ");";
        synchronized (pending) {
            if (!ready) {
                pending.add(js);
                return;
            }
        }
        execute(js);
    }

    private void execute(String js) {
        browser.getCefBrowser().executeJavaScript(js, browser.getCefBrowser().getURL(), 0);
    }

    // ------------------------------------------------------------------------------------------------ messages

    /** Called on a CEF thread. */
    private void handle(JsonObject m) {
        String type = m.get("type").getAsString();
        switch (type) {
            case "ready" -> {
                JsonObject init = new JsonObject();
                init.addProperty("type", "init");
                init.addProperty("state", ThreadManager.getInstance(project).threadsJson());
                init.add("settings", settingsJson());
                init.add("theme", GSON.toJsonTree(Theme.cssVariables()));
                List<String> queued;
                synchronized (pending) {
                    ready = true;
                    queued = new ArrayList<>(pending);
                    pending.clear();
                }
                execute("window.__claudeThreadsReceive(" + GSON.toJson(init) + ");");
                queued.forEach(this::execute);
            }
            case "spawn" -> {
                String procId = m.get("procId").getAsString();
                List<String> args = new ArrayList<>();
                for (JsonElement a : m.getAsJsonArray("args")) args.add(a.getAsString());
                String stdin = m.get("stdin").getAsString();
                boolean keepStdinOpen = m.has("keepStdinOpen") && m.get("keepStdinOpen").getAsBoolean();
                onEdt(() -> {
                    FileDocumentManager.getInstance().saveAllDocuments(); // let Claude see unsaved editor changes
                    processes.spawn(procId, args, stdin, project.getBasePath(), keepStdinOpen);
                });
            }
            case "writeStdin" -> processes.write(m.get("procId").getAsString(), m.get("data").getAsString());
            case "closeStdin" -> processes.closeStdin(m.get("procId").getAsString());
            case "kill" -> processes.kill(m.get("procId").getAsString());
            case "saveState" -> ThreadManager.getInstance(project).setThreadsJson(m.get("json").getAsString());
            case "turnFinished" -> {
                if (ClaudeSettings.getInstance().data().refreshFilesAfterTurn) {
                    VirtualFile dir = ProjectUtil.guessProjectDir(project);
                    if (dir != null) VfsUtil.markDirtyAndRefresh(true, true, true, dir);
                }
            }
            case "openFile" -> onEdt(() -> openFile(m.get("path").getAsString()));
            case "showDiff" -> onEdt(() -> showDiff(m.get("path").isJsonNull() ? null : m.get("path").getAsString(),
                    m.get("before").getAsString(), m.get("after").getAsString()));
            case "openUrl" -> BrowserUtil.browse(m.get("url").getAsString());
            case "copy" -> CopyPasteManager.getInstance().setContents(new StringSelection(m.get("text").getAsString()));
            case "openSettings" -> onEdt(() -> ShowSettingsUtil.getInstance().showSettingsDialog(project, ClaudeSettingsConfigurable.class));
            default -> LOG.debug("Unknown message from the Claude Threads UI: " + type);
        }
    }

    private static JsonObject settingsJson() {
        ClaudeSettings.Data d = ClaudeSettings.getInstance().data();
        JsonObject s = new JsonObject();
        s.addProperty("defaultModel", d.defaultModel == null ? "" : d.defaultModel);
        s.addProperty("defaultPermissionMode", d.defaultPermissionMode == null ? "acceptEdits" : d.defaultPermissionMode);
        s.addProperty("extraArgs", d.extraArgs == null ? "" : d.extraArgs);
        return s;
    }

    private void openFile(String path) {
        File f = new File(path);
        if (!f.isAbsolute() && project.getBasePath() != null) f = new File(project.getBasePath(), path);
        VirtualFile vf = LocalFileSystem.getInstance().refreshAndFindFileByIoFile(f);
        if (vf != null) FileEditorManager.getInstance(project).openFile(vf, true);
    }

    private void showDiff(String path, String before, String after) {
        DiffContentFactory f = DiffContentFactory.getInstance();
        String name = path == null ? "Edit" : new File(path).getName();
        SimpleDiffRequest req = new SimpleDiffRequest("Claude edit: " + name,
                f.create(project, before), f.create(project, after), "Before", "After");
        DiffManager.getInstance().showDiff(project, req);
    }

    private void onEdt(Runnable r) {
        ApplicationManager.getApplication().invokeLater(() -> {
            if (!project.isDisposed()) r.run();
        }, ModalityState.any());
    }

    @Override
    public void dispose() {
        // Children (browser, query, processes) are disposed by the Disposer.
    }
}
