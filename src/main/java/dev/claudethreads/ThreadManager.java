package dev.claudethreads;

import com.intellij.openapi.components.*;
import com.intellij.openapi.project.Project;
import org.jetbrains.annotations.NotNull;

import java.util.function.Consumer;

/**
 * Per-project storage for the threads, which the shared web UI owns and serializes. The state name and field are
 * unchanged from the Swing version of the plugin, so existing threads carry over.
 */
@Service(Service.Level.PROJECT)
@State(name = "ClaudeThreads", storages = @Storage(StoragePathMacros.WORKSPACE_FILE))
public final class ThreadManager implements PersistentStateComponent<ThreadManager.Persisted> {

    public static final class Persisted {
        public String threadsJson = "[]";
    }

    private volatile Persisted state = new Persisted();
    private volatile Consumer<String> inputSink;

    public static ThreadManager getInstance(Project project) {
        return project.getService(ThreadManager.class);
    }

    public String threadsJson() {
        return state.threadsJson;
    }

    public void setThreadsJson(String json) {
        Persisted p = new Persisted();
        p.threadsJson = json == null ? "[]" : json;
        state = p;
    }

    /** Where "Ask Claude about selection" puts text: the open tool window's message box. */
    public void setInputSink(Consumer<String> sink) {
        inputSink = sink;
    }

    public boolean insertIntoInput(String text) {
        Consumer<String> sink = inputSink;
        if (sink == null) return false;
        sink.accept(text);
        return true;
    }

    @Override
    public @NotNull Persisted getState() {
        return state;
    }

    @Override
    public void loadState(@NotNull Persisted loaded) {
        state = loaded;
    }
}
