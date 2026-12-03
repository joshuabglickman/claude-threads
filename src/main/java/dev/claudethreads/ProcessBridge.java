package dev.claudethreads;

import com.google.gson.JsonObject;
import com.intellij.execution.configurations.GeneralCommandLine;
import com.intellij.openapi.Disposable;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.diagnostic.Logger;
import dev.claudethreads.settings.ClaudeSettings;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;

/**
 * Runs {@code claude} processes for the web UI and streams their output back to it as {@code stdout}, {@code stderr},
 * {@code exit} and {@code spawnError} messages (see webview/src/protocol.ts).
 */
public final class ProcessBridge implements Disposable {
    private static final Logger LOG = Logger.getInstance(ProcessBridge.class);

    private final Consumer<JsonObject> post;
    private final Map<String, Process> processes = new ConcurrentHashMap<>();
    /** stdin of processes started with keepStdinOpen, until closed. */
    private final Map<String, Writer> inputs = new ConcurrentHashMap<>();
    /** Ids that were killed before their process had started. */
    private final Set<String> killed = ConcurrentHashMap.newKeySet();
    private volatile boolean disposed;

    public ProcessBridge(Consumer<JsonObject> post) {
        this.post = post;
    }

    /**
     * Starts {@code claude <args>} in {@code workDir} on a pooled thread and writes {@code stdin} to it. stdin is then
     * closed, unless {@code keepStdinOpen}: then it stays open for {@link #write} until {@link #closeStdin}.
     */
    public void spawn(String procId, List<String> args, String stdin, String workDir, boolean keepStdinOpen) {
        ApplicationManager.getApplication().executeOnPooledThread(() -> run(procId, args, stdin, workDir, keepStdinOpen));
    }

    /** Writes to the stdin of a process started with keepStdinOpen; ignored once it is closed or gone. */
    public void write(String procId, String data) {
        Writer w = inputs.get(procId);
        if (w == null) return;
        synchronized (w) {
            try {
                w.write(data);
                w.flush();
            } catch (IOException e) {
                LOG.debug("Could not write to Claude's input", e);
                closeStdin(procId);
            }
        }
    }

    public void closeStdin(String procId) {
        Writer w = inputs.remove(procId);
        if (w == null) return;
        synchronized (w) {
            try {
                w.close();
            } catch (IOException e) {
                LOG.debug("Claude's input was already closed", e);
            }
        }
    }

    private void run(String procId, List<String> args, String stdin, String workDir, boolean keepStdinOpen) {
        if (disposed || killed.remove(procId)) {
            post(message("exit", procId, "code", -1));
            return;
        }
        List<String> cmd = new ArrayList<>();
        cmd.add(ClaudeSettings.getInstance().resolveCliPath());
        cmd.addAll(args);
        Process p;
        try {
            GeneralCommandLine cl = new GeneralCommandLine(cmd)
                    .withCharset(StandardCharsets.UTF_8)
                    .withParentEnvironmentType(GeneralCommandLine.ParentEnvironmentType.CONSOLE);
            if (workDir != null) cl.withWorkDirectory(workDir);
            p = cl.createProcess();
        } catch (Exception e) {
            LOG.warn("Could not start Claude", e);
            post(message("spawnError", procId, "message", cmd.get(0) + ": " + e.getMessage()));
            return;
        }
        processes.put(procId, p);
        if (killed.remove(procId)) killTree(p);
        try {
            Thread errReader = new Thread(() -> drain(p.getErrorStream(), procId), "claude-stderr");
            errReader.setDaemon(true);
            errReader.start();
            Writer w = new OutputStreamWriter(p.getOutputStream(), StandardCharsets.UTF_8);
            if (keepStdinOpen) {
                inputs.put(procId, w);
                write(procId, stdin);
            } else {
                try (w) {
                    w.write(stdin);
                } catch (IOException e) {
                    LOG.debug("Claude closed its input early", e);
                }
            }
            try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = r.readLine()) != null) {
                    post(message("stdout", procId, "line", line));
                }
            } catch (IOException e) {
                LOG.debug("Claude output closed", e);
            }
            int exit = p.waitFor();
            errReader.join(2000);
            post(message("exit", procId, "code", exit));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            post(message("exit", procId, "code", -1));
        } finally {
            closeStdin(procId);
            processes.remove(procId);
        }
    }

    private void drain(InputStream in, String procId) {
        try (BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            String line;
            while ((line = r.readLine()) != null) {
                post(message("stderr", procId, "text", line + "\n"));
            }
        } catch (IOException ignored) {
        }
    }

    /** Kills the process and everything it spawned (shell commands, subagents…). */
    public void kill(String procId) {
        Process p = processes.get(procId);
        if (p != null) killTree(p);
        else killed.add(procId);
    }

    private static void killTree(Process p) {
        try {
            p.toHandle().descendants().forEach(ProcessHandle::destroyForcibly);
        } catch (Exception e) {
            LOG.debug(e);
        }
        p.destroyForcibly();
    }

    private void post(JsonObject msg) {
        if (!disposed) post.accept(msg);
    }

    private static JsonObject message(String type, String procId, String key, Object value) {
        JsonObject o = new JsonObject();
        o.addProperty("type", type);
        o.addProperty("procId", procId);
        if (value instanceof Number n) o.addProperty(key, n);
        else o.addProperty(key, String.valueOf(value));
        return o;
    }

    @Override
    public void dispose() {
        disposed = true;
        for (String id : inputs.keySet()) closeStdin(id);
        for (Process p : processes.values()) killTree(p);
        processes.clear();
    }
}
