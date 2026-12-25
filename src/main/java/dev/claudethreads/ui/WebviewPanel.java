package dev.claudethreads.ui;

import com.google.gson.*;
import com.intellij.diff.DiffContentFactory;
import com.intellij.diff.DiffManager;
import com.intellij.diff.requests.SimpleDiffRequest;
import com.intellij.ide.BrowserUtil;
import com.intellij.ide.dnd.FileCopyPasteUtil;
import com.intellij.ide.ui.LafManagerListener;
import com.intellij.openapi.Disposable;
import com.intellij.openapi.actionSystem.ActionManager;
import com.intellij.openapi.actionSystem.ActionPopupMenu;
import com.intellij.openapi.actionSystem.ActionUpdateThread;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.actionSystem.DefaultActionGroup;
import com.intellij.openapi.actionSystem.IdeActions;
import com.intellij.openapi.actionSystem.ex.ActionUtil;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ModalityState;
import com.intellij.openapi.diagnostic.Logger;
import com.intellij.openapi.fileEditor.FileDocumentManager;
import com.intellij.openapi.fileEditor.FileEditorManager;
import com.intellij.openapi.ide.CopyPasteManager;
import com.intellij.openapi.options.ShowSettingsUtil;
import com.intellij.openapi.project.DumbAwareAction;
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
import org.cef.browser.CefBrowser;
import org.cef.browser.CefFrame;
import org.cef.callback.CefContextMenuParams;
import org.cef.callback.CefMenuModel;
import org.cef.handler.CefContextMenuHandlerAdapter;
import org.jetbrains.annotations.NotNull;

import javax.swing.*;
import java.awt.*;
import java.awt.datatransfer.DataFlavor;
import java.awt.datatransfer.StringSelection;
import java.awt.datatransfer.Transferable;
import java.awt.dnd.DnDConstants;
import java.awt.dnd.DropTarget;
import java.awt.dnd.DropTargetAdapter;
import java.awt.dnd.DropTargetDragEvent;
import java.awt.dnd.DropTargetDropEvent;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.nio.file.Files;
import java.util.Base64;
import java.util.Locale;
import javax.imageio.ImageIO;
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
    /** CefBrowser.invalidate(): newer IntelliJ versions only, the ones whose out-of-process browser needs it. */
    private static final java.lang.reflect.Method INVALIDATE = findInvalidate();

    private static java.lang.reflect.Method findInvalidate() {
        try {
            return CefBrowser.class.getMethod("invalidate");
        } catch (NoSuchMethodException e) {
            return null;
        }
    }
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
        installClipboardSupport();
        installDropSupport();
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

    // ------------------------------------------------------------------------------------------------ clipboard

    /** The browser's editing commands, each tied to the IDE action whose keyboard shortcuts it takes over. */
    private enum Edit {
        UNDO(IdeActions.ACTION_UNDO, "Undo"),
        REDO(IdeActions.ACTION_REDO, "Redo"),
        CUT(IdeActions.ACTION_CUT, "Cut"),
        COPY(IdeActions.ACTION_COPY, "Copy"),
        PASTE(IdeActions.ACTION_PASTE, "Paste"),
        SELECT_ALL(IdeActions.ACTION_SELECT_ALL, "Select All");

        final String actionId;
        final String text;

        Edit(String actionId, String text) {
            this.actionId = actionId;
            this.text = text;
        }
    }

    /**
     * Makes copy, cut, paste, select-all and undo work in the page.
     * <p>
     * Keyboard: the IDE sees key presses before the browser does, and its global $Copy/$Paste/$Undo/... keymap
     * actions don't know about the page; $Undo even falls back to the project's undo stack and undoes editor changes.
     * So the browser component registers local actions for the same (user-configured) shortcuts; local actions win
     * over the keymap, and they run the browser's own editing command.
     * <p>
     * Mouse: Chromium's context menu is unreliable in JCEF's default off-screen rendering mode, and in windowed mode
     * it offers Back/Forward/Print/View Source. It is replaced by an IDE popup with the editing commands.
     */
    private void installClipboardSupport() {
        JComponent target = browser.getComponent();
        for (Edit edit : Edit.values()) new EditAction(edit, true, true).registerCustomShortcutSet(target, this);

        browser.setProperty(JBCefBrowserBase.Properties.NO_CONTEXT_MENU, Boolean.TRUE);
        CefContextMenuHandlerAdapter menuHandler = new CefContextMenuHandlerAdapter() {
            @Override
            public void onBeforeContextMenu(CefBrowser b, CefFrame frame, CefContextMenuParams params, CefMenuModel model) {
                model.clear(); // no Chromium menu; ours is shown instead
                // Read everything now: params are only valid during this callback.
                int flags = params.getEditStateFlags();
                boolean editable = params.isEditable();
                String selection = params.getSelectionText();
                String link = params.getLinkUrl();
                int x = params.getXCoord();
                int y = params.getYCoord();
                ApplicationManager.getApplication().invokeLater(
                        () -> showContextMenu(x, y, editable, flags, selection, link), ModalityState.any());
            }
        };
        browser.getJBCefClient().addContextMenuHandler(menuHandler, browser.getCefBrowser());
        Disposer.register(this, () -> browser.getJBCefClient().removeContextMenuHandler(menuHandler, browser.getCefBrowser()));
    }

    private void showContextMenu(int x, int y, boolean editable, int flags, String selection, String link) {
        JComponent target = browser.getComponent();
        if (project.isDisposed() || !target.isShowing()) return;
        boolean hasSelection = selection != null && !selection.isEmpty();
        DefaultActionGroup group = new DefaultActionGroup();
        if (editable) {
            group.add(new EditAction(Edit.UNDO, false, can(flags, CefContextMenuParams.EditStateFlags.CM_EDITFLAG_CAN_UNDO)));
            group.add(new EditAction(Edit.REDO, false, can(flags, CefContextMenuParams.EditStateFlags.CM_EDITFLAG_CAN_REDO)));
            group.addSeparator();
            group.add(new EditAction(Edit.CUT, false, hasSelection || can(flags, CefContextMenuParams.EditStateFlags.CM_EDITFLAG_CAN_CUT)));
        }
        group.add(new EditAction(Edit.COPY, false, hasSelection || can(flags, CefContextMenuParams.EditStateFlags.CM_EDITFLAG_CAN_COPY)));
        if (editable) group.add(new EditAction(Edit.PASTE, false, true));
        if (link != null && !link.isEmpty()) {
            group.add(new DumbAwareAction("Copy Link Address") {
                @Override
                public void actionPerformed(@NotNull AnActionEvent e) {
                    CopyPasteManager.getInstance().setContents(new StringSelection(link));
                }
            });
        }
        group.addSeparator();
        group.add(new EditAction(Edit.SELECT_ALL, false, true));
        ActionPopupMenu menu = ActionManager.getInstance().createActionPopupMenu("ClaudeThreadsWebviewPopup", group);
        menu.setTargetComponent(target);
        menu.getComponent().show(target, x, y);
    }

    private static boolean can(int flags, int flag) {
        return (flags & flag) != 0;
    }

    /** Runs an editing command in the page. Callable from any thread. */
    private void runEdit(Edit edit) {
        CefBrowser cef = browser.getCefBrowser();
        CefFrame frame = cef.getFocusedFrame();
        if (frame == null) frame = cef.getMainFrame();
        if (frame == null) return;
        switch (edit) {
            case UNDO -> frame.undo();
            case REDO -> frame.redo();
            case CUT -> frame.cut();
            case COPY -> frame.copy();
            case PASTE -> frame.paste();
            // In a text field: select its text. Elsewhere: the conversation rather than the whole page (see main.ts).
            case SELECT_ALL -> frame.executeJavaScript(
                    "window.__claudeThreadsSelectAll ? window.__claudeThreadsSelectAll() : document.execCommand('selectAll');",
                    cef.getURL(), 0);
        }
    }

    /** An editing command, for the page's keyboard shortcuts or its context menu. */
    private final class EditAction extends DumbAwareAction {
        private final Edit edit;
        private final boolean fromKeyboard;
        private final boolean enabled;

        EditAction(Edit edit, boolean fromKeyboard, boolean enabled) {
            this.edit = edit;
            this.fromKeyboard = fromKeyboard;
            this.enabled = enabled;
            // Text, icon and the user's keymap shortcuts of the IDE's own action.
            if (ActionManager.getInstance().getAction(edit.actionId) != null) ActionUtil.copyFrom(this, edit.actionId);
            getTemplatePresentation().setText(edit.text);
        }

        @Override
        public @NotNull ActionUpdateThread getActionUpdateThread() {
            return ActionUpdateThread.EDT;
        }

        @Override
        public void update(@NotNull AnActionEvent e) {
            e.getPresentation().setVisible(true);
            e.getPresentation().setEnabled(enabled);
        }

        @Override
        public void actionPerformed(@NotNull AnActionEvent e) {
            // In windowed (non-OSR) mode Chromium gets the key itself and has already run the command; the IDE only
            // sees a copy of the key event. The action then just keeps the IDE's global action from also running.
            if (fromKeyboard && !browser.isOffScreenRendering() && edit != Edit.SELECT_ALL) return;
            runEdit(edit);
        }
    }

    // ------------------------------------------------------------------------------------------------ drag and drop

    /** Image file extensions attached as images, with their media types (same list as IMAGE_TYPES in protocol.ts). */
    private static final Map<String, String> IMAGE_TYPES = Map.of(
            "png", "image/png", "jpg", "image/jpeg", "jpeg", "image/jpeg", "gif", "image/gif", "webp", "image/webp",
            "bmp", "image/bmp");
    /** Bigger dropped images are inserted as paths instead (the page scales attached images down anyway). */
    private static final long MAX_DROPPED_IMAGE_BYTES = 30L * 1024 * 1024;

    /**
     * Dropping files on the panel attaches images to the message and inserts the paths of other files.
     * <p>
     * In JCEF's off-screen rendering mode (the default) the page doesn't get OS drops, and files dragged from the
     * Project view are Swing drags either way, so the drop is handled here and sent to the page. In windowed mode
     * Chromium owns the native window and handles OS drops itself (see initDrop in app.ts).
     */
    private void installDropSupport() {
        if (!browser.isOffScreenRendering()) return;
        new DropTarget(browser.getComponent(), DnDConstants.ACTION_COPY, new DropTargetAdapter() {
            @Override
            public void dragEnter(DropTargetDragEvent e) {
                accept(e);
            }

            @Override
            public void dragOver(DropTargetDragEvent e) {
                accept(e);
            }

            private void accept(DropTargetDragEvent e) {
                if (FileCopyPasteUtil.isFileListFlavorAvailable(e.getCurrentDataFlavors())
                        || e.isDataFlavorSupported(DataFlavor.imageFlavor)) {
                    e.acceptDrag(DnDConstants.ACTION_COPY);
                } else {
                    e.rejectDrag();
                }
            }

            @Override
            public void drop(DropTargetDropEvent e) {
                e.acceptDrop(DnDConstants.ACTION_COPY);
                Transferable t = e.getTransferable();
                List<File> files = FileCopyPasteUtil.getFileList(t);
                Image image = null;
                if (files == null && t.isDataFlavorSupported(DataFlavor.imageFlavor)) {
                    try {
                        image = (Image) t.getTransferData(DataFlavor.imageFlavor);
                    } catch (Exception ex) {
                        LOG.info("Could not read the dropped image", ex);
                    }
                }
                e.dropComplete(files != null || image != null);
                Image dropped = image;
                // Read the files off the UI thread; the transfer data itself is only valid during the drop.
                ApplicationManager.getApplication().executeOnPooledThread(() -> {
                    if (files != null) attachFiles(files);
                    else if (dropped != null) attachImage(dropped);
                });
            }
        }, true);
    }

    private void attachFiles(List<File> files) {
        JsonArray images = new JsonArray();
        List<String> paths = new ArrayList<>();
        for (File f : files) {
            String name = f.getName();
            int dot = name.lastIndexOf('.');
            String mediaType = dot < 0 ? null : IMAGE_TYPES.get(name.substring(dot + 1).toLowerCase(Locale.ROOT));
            if (mediaType != null && f.isFile() && f.length() <= MAX_DROPPED_IMAGE_BYTES) {
                try {
                    images.add(image(name, mediaType, Files.readAllBytes(f.toPath())));
                    continue;
                } catch (IOException ex) {
                    LOG.info("Could not read " + f, ex);
                }
            }
            paths.add(displayPath(f));
        }
        if (!images.isEmpty()) postImages(images);
        if (!paths.isEmpty()) {
            JsonObject m = new JsonObject();
            m.addProperty("type", "insertText");
            m.addProperty("text", String.join(" ", paths) + " ");
            post(m);
        }
    }

    /** An image dragged from somewhere that offers pixels rather than a file (e.g. some browsers). */
    private void attachImage(Image img) {
        try {
            BufferedImage b = new BufferedImage(Math.max(1, img.getWidth(null)), Math.max(1, img.getHeight(null)), BufferedImage.TYPE_INT_ARGB);
            Graphics2D g = b.createGraphics();
            g.drawImage(img, 0, 0, null);
            g.dispose();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            ImageIO.write(b, "png", out);
            JsonArray images = new JsonArray();
            images.add(image("dropped-image.png", "image/png", out.toByteArray()));
            postImages(images);
        } catch (IOException ex) {
            LOG.info("Could not encode the dropped image", ex);
        }
    }

    private static JsonObject image(String name, String mediaType, byte[] bytes) {
        JsonObject i = new JsonObject();
        i.addProperty("name", name);
        i.addProperty("mediaType", mediaType);
        i.addProperty("data", Base64.getEncoder().encodeToString(bytes));
        return i;
    }

    private void postImages(JsonArray images) {
        JsonObject m = new JsonObject();
        m.addProperty("type", "attachImages");
        m.add("images", images);
        post(m);
    }

    /** Project-relative (with forward slashes) when inside the project, else absolute. */
    private String displayPath(File f) {
        String base = project.getBasePath();
        String abs = f.getAbsolutePath();
        if (base != null) {
            String b = new File(base).getAbsolutePath();
            if (abs.startsWith(b + File.separator)) return abs.substring(b.length() + 1).replace(File.separatorChar, '/');
        }
        return abs;
    }

    // ------------------------------------------------------------------------------------------------ messages

    /** Has the whole frame painted again, over parts that IntelliJ 2026.3's out-of-process browser left stale. */
    private void redraw() {
        if (INVALIDATE == null) return;
        try {
            INVALIDATE.invoke(browser.getCefBrowser());
        } catch (ReflectiveOperationException e) {
            LOG.debug("Couldn't redraw the Claude Threads panel", e);
        }
    }

    /** Called on a CEF thread. */
    private void handle(JsonObject m) {
        String type = m.get("type").getAsString();
        switch (type) {
            case "ready" -> {
                JsonObject init = new JsonObject();
                init.addProperty("type", "init");
                init.addProperty("state", ThreadManager.getInstance(project).threadsJson());
                init.addProperty("permissionMode", ThreadManager.getInstance(project).permissionModeJson());
                init.add("settings", settingsJson());
                init.add("theme", GSON.toJsonTree(Theme.cssVariables()));
                init.addProperty("pageZoom", Math.pow(1.2, browser.getCefBrowser().getZoomLevel()));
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
                    // Let Claude see unsaved editor changes. Saving must never keep Claude from starting.
                    try {
                        FileDocumentManager.getInstance().saveAllDocuments();
                    } catch (Throwable t) {
                        LOG.warn("Could not save documents before starting Claude", t);
                    }
                    processes.spawn(procId, args, stdin, project.getBasePath(), keepStdinOpen);
                });
            }
            case "writeStdin" -> processes.write(m.get("procId").getAsString(), m.get("data").getAsString());
            case "closeStdin" -> processes.closeStdin(m.get("procId").getAsString());
            case "kill" -> processes.kill(m.get("procId").getAsString());
            case "saveState" -> ThreadManager.getInstance(project).setThreadsJson(m.get("json").getAsString());
            case "savePermissionMode" -> ThreadManager.getInstance(project).setPermissionModeJson(m.get("json").getAsString());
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
            case "setZoom" -> ClaudeSettings.getInstance().setZoom(m.get("zoom").getAsInt());
            // Chromium's zoom level: each step is a factor of 1.2.
            case "setPageZoom" -> browser.getCefBrowser().setZoomLevel(Math.log(m.get("factor").getAsDouble()) / Math.log(1.2));
            case "redraw" -> redraw();
            case "openSettings" -> onEdt(() -> ShowSettingsUtil.getInstance().showSettingsDialog(project, ClaudeSettingsConfigurable.class));
            default -> LOG.debug("Unknown message from the Claude Threads UI: " + type);
        }
    }

    private static JsonObject settingsJson() {
        ClaudeSettings.Data d = ClaudeSettings.getInstance().data();
        JsonObject s = new JsonObject();
        s.addProperty("defaultModel", d.defaultModel == null ? "" : d.defaultModel);
        s.addProperty("defaultPermissionMode", d.defaultPermissionMode == null ? "acceptEdits" : d.defaultPermissionMode);
        s.addProperty("zoom", d.zoom);
        s.addProperty("fontFamily", d.fontFamily == null ? "" : d.fontFamily);
        s.addProperty("fontSize", d.fontSize);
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

    /**
     * Runs on the UI thread in the default modality: a write-safe context, which saving documents and opening files
     * need. (ModalityState.any() is not write-safe: saveAllDocuments then fails, and Claude never started.)
     */
    private void onEdt(Runnable r) {
        ApplicationManager.getApplication().invokeLater(() -> {
            if (!project.isDisposed()) r.run();
        }, ModalityState.defaultModalityState());
    }

    @Override
    public void dispose() {
        // Children (browser, query, processes) are disposed by the Disposer.
    }
}
