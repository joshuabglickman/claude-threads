package dev.claudethreads;

import com.google.gson.Gson;
import com.google.gson.reflect.TypeToken;
import com.intellij.openapi.Disposable;
import com.intellij.openapi.components.*;
import com.intellij.openapi.fileEditor.FileDocumentManager;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.project.ProjectUtil;
import com.intellij.openapi.vfs.VfsUtil;
import com.intellij.openapi.vfs.VirtualFile;
import dev.claudethreads.model.ChatThread;
import dev.claudethreads.model.Segment;
import dev.claudethreads.model.Turn;
import dev.claudethreads.settings.ClaudeSettings;
import org.jetbrains.annotations.NotNull;

import java.util.*;
import java.util.concurrent.CopyOnWriteArrayList;

/** Owns all threads of a project, starts/cancels their Claude processes and persists them across restarts. */
@Service(Service.Level.PROJECT)
@State(name = "ClaudeThreads", storages = @Storage(StoragePathMacros.WORKSPACE_FILE))
public final class ThreadManager implements PersistentStateComponent<ThreadManager.Persisted>, Disposable {

    public static final class Persisted {
        public String threadsJson = "[]";
    }

    public interface Listener {
        /** The list of threads changed (added, removed, reordered) or a thread's state changed. */
        void threadsChanged();
    }

    private static final Gson GSON = new Gson();

    private final Project project;
    private final List<ChatThread> threads = new ArrayList<>();
    private final Map<String, ClaudeRunner> runners = new HashMap<>();
    private final List<Listener> listeners = new CopyOnWriteArrayList<>();
    private java.util.function.Consumer<String> inputSink;

    public ThreadManager(Project project) {
        this.project = project;
    }

    public static ThreadManager getInstance(Project project) {
        return project.getService(ThreadManager.class);
    }

    /** Where "Ask Claude about selection" puts text: the open tool window's message box. */
    public void setInputSink(java.util.function.Consumer<String> sink) {
        inputSink = sink;
    }

    public boolean insertIntoInput(String text) {
        if (inputSink == null) return false;
        inputSink.accept(text);
        return true;
    }

    public List<ChatThread> threads() {
        return Collections.unmodifiableList(threads);
    }

    public void addListener(Listener l, Disposable parent) {
        listeners.add(l);
        com.intellij.openapi.util.Disposer.register(parent, () -> listeners.remove(l));
    }

    private void fireListChanged() {
        for (Listener l : listeners) l.threadsChanged();
    }

    private void watch(ChatThread t) {
        t.listeners().add(this::fireListChanged);
    }

    public ChatThread newThread() {
        ClaudeSettings.Data s = ClaudeSettings.getInstance().data();
        ChatThread t = new ChatThread();
        t.model = s.defaultModel;
        t.permissionMode = s.defaultPermissionMode;
        watch(t);
        threads.add(0, t);
        fireListChanged();
        return t;
    }

    public void deleteThread(ChatThread t) {
        cancel(t);
        threads.remove(t);
        fireListChanged();
    }

    public int runningCount() {
        return runners.size();
    }

    /** Appends a message to the thread and starts Claude on it. */
    public void send(ChatThread t, String text) {
        if (text == null || text.isBlank() || t.isRunning()) return;
        if (t.turns.isEmpty()) t.title = makeTitle(text);
        Turn turn = new Turn(text.trim(), t.continuationSessionId());
        t.turns.add(turn);
        t.structureRevision++;
        start(t, turn);
    }

    /**
     * Replaces message {@code turnIndex} with new text, discards it and every later turn, and re-runs from the
     * session state that existed right before that message was originally sent.
     */
    public void editAndResend(ChatThread t, int turnIndex, String newText) {
        if (newText == null || newText.isBlank() || turnIndex < 0 || turnIndex >= t.turns.size()) return;
        cancel(t);
        String parent = t.turns.get(turnIndex).parentSessionId;
        while (t.turns.size() > turnIndex) t.turns.remove(t.turns.size() - 1);
        if (turnIndex == 0) t.title = makeTitle(newText);
        Turn turn = new Turn(newText.trim(), parent);
        t.turns.add(turn);
        t.structureRevision++;
        start(t, turn);
    }

    public void cancel(ChatThread t) {
        ClaudeRunner r = runners.remove(t.id);
        if (r != null) r.cancel();
        fireListChanged();
    }

    public void cancelAll() {
        for (ChatThread t : new ArrayList<>(threads)) cancel(t);
    }

    private void start(ChatThread t, Turn turn) {
        FileDocumentManager.getInstance().saveAllDocuments(); // let Claude see unsaved editor changes
        ClaudeRunner runner = new ClaudeRunner(t, turn, project.getBasePath(), r -> {
            if (runners.get(t.id) == r) runners.remove(t.id);
            if (ClaudeSettings.getInstance().data().refreshFilesAfterTurn) refreshProjectFiles();
            t.fireChanged();
        });
        runners.put(t.id, runner);
        runner.start();
    }

    private void refreshProjectFiles() {
        VirtualFile dir = ProjectUtil.guessProjectDir(project);
        if (dir != null) VfsUtil.markDirtyAndRefresh(true, true, true, dir);
    }

    private static String makeTitle(String text) {
        String first = text.strip().lines().findFirst().orElse("New thread");
        return first.length() > 60 ? first.substring(0, 57) + "…" : first;
    }

    // ---------------------------------------------------------------- persistence

    @Override
    public @NotNull Persisted getState() {
        Persisted p = new Persisted();
        p.threadsJson = GSON.toJson(threads);
        return p;
    }

    @Override
    public void loadState(@NotNull Persisted state) {
        List<ChatThread> loaded;
        try {
            loaded = GSON.fromJson(state.threadsJson, new TypeToken<List<ChatThread>>() {}.getType());
        } catch (Exception e) {
            loaded = null;
        }
        threads.clear();
        if (loaded == null) return;
        for (ChatThread t : loaded) {
            if (t == null) continue;
            for (Turn turn : t.turns) {
                if (turn.isActive()) {
                    turn.status = Turn.Status.INTERRUPTED;
                    turn.segments.add(new Segment(Segment.Kind.INFO, "Interrupted (IDE was closed)."));
                }
                for (Segment s : turn.segments) s.complete = true;
            }
            watch(t);
            threads.add(t);
        }
    }

    @Override
    public void dispose() {
        cancelAll();
    }
}
