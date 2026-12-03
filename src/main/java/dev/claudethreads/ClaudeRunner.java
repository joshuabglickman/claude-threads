package dev.claudethreads;

import com.google.gson.*;
import com.intellij.execution.configurations.GeneralCommandLine;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ModalityState;
import com.intellij.openapi.diagnostic.Logger;
import com.intellij.openapi.util.text.StringUtil;
import com.intellij.util.execution.ParametersListUtil;
import dev.claudethreads.model.ChatThread;
import dev.claudethreads.model.Segment;
import dev.claudethreads.model.Turn;
import dev.claudethreads.settings.ClaudeSettings;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/**
 * Runs one turn of a thread as a headless Claude Code process ({@code claude -p --output-format stream-json})
 * and translates its event stream into {@link Segment}s. Every turn forks the session it continues from, so the
 * session a turn started from is never modified, which is what makes "edit a prior message and re-run" possible.
 */
public final class ClaudeRunner {
    private static final Logger LOG = Logger.getInstance(ClaudeRunner.class);
    private static final int MAX_RESULT_CHARS = 20_000;
    private static final Gson PRETTY = new GsonBuilder().setPrettyPrinting().disableHtmlEscaping().create();

    private final ChatThread thread;
    private final Turn turn;
    private final String workDir;
    private final Consumer<ClaudeRunner> onFinished;
    private volatile Process process;
    private volatile boolean cancelled;
    private final StringBuilder stderr = new StringBuilder();

    public ClaudeRunner(ChatThread thread, Turn turn, String workDir, Consumer<ClaudeRunner> onFinished) {
        this.thread = thread;
        this.turn = turn;
        this.workDir = workDir;
        this.onFinished = onFinished;
    }

    public Turn turn() {
        return turn;
    }

    public void start() {
        turn.status = Turn.Status.RUNNING;
        turn.startedAt = System.currentTimeMillis();
        turn.activity = "Starting Claude…";
        thread.fireChanged();
        ApplicationManager.getApplication().executeOnPooledThread(this::run);
    }

    /** Kills the Claude process and everything it spawned (shell commands, subagents…). */
    public void cancel() {
        cancelled = true;
        Process p = process;
        if (p != null) {
            try {
                p.toHandle().descendants().forEach(ProcessHandle::destroyForcibly);
            } catch (Exception e) {
                LOG.debug(e);
            }
            p.destroyForcibly();
        }
        onEdt(() -> {
            if (turn.isActive()) {
                turn.status = Turn.Status.CANCELLED;
                turn.finishedAt = System.currentTimeMillis();
                turn.activity = null;
                closeOpenTools("Cancelled");
                turn.segments.add(new Segment(Segment.Kind.INFO, "Cancelled by user."));
                thread.fireChanged();
            }
        });
    }

    private List<String> buildCommand() {
        ClaudeSettings.Data s = ClaudeSettings.getInstance().data();
        List<String> cmd = new ArrayList<>();
        cmd.add(ClaudeSettings.getInstance().resolveCliPath());
        cmd.add("-p");
        cmd.add("--output-format");
        cmd.add("stream-json");
        cmd.add("--verbose");
        cmd.add("--include-partial-messages");
        String mode = StringUtil.defaultIfEmpty(thread.permissionMode, s.defaultPermissionMode);
        if (!StringUtil.isEmptyOrSpaces(mode) && !"default".equals(mode)) {
            cmd.add("--permission-mode");
            cmd.add(mode);
        }
        String model = StringUtil.defaultIfEmpty(thread.model, s.defaultModel);
        if (!StringUtil.isEmptyOrSpaces(model)) {
            cmd.add("--model");
            cmd.add(model.trim());
        }
        if (turn.parentSessionId != null) {
            cmd.add("--resume");
            cmd.add(turn.parentSessionId);
            cmd.add("--fork-session");
        }
        if (!StringUtil.isEmptyOrSpaces(s.extraArgs)) {
            cmd.addAll(ParametersListUtil.parse(s.extraArgs));
        }
        return cmd;
    }

    private void run() {
        try {
            GeneralCommandLine cl = new GeneralCommandLine(buildCommand())
                    .withCharset(StandardCharsets.UTF_8)
                    .withParentEnvironmentType(GeneralCommandLine.ParentEnvironmentType.CONSOLE);
            if (workDir != null) cl.withWorkDirectory(workDir);
            Process p = cl.createProcess();
            process = p;
            if (cancelled) {
                cancel();
                return;
            }
            Thread errReader = new Thread(() -> drainStderr(p), "claude-stderr");
            errReader.setDaemon(true);
            errReader.start();

            try (Writer w = new OutputStreamWriter(p.getOutputStream(), StandardCharsets.UTF_8)) {
                w.write(turn.userText);
            }
            try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = r.readLine()) != null) {
                    if (line.isBlank()) continue;
                    JsonObject ev;
                    try {
                        ev = JsonParser.parseString(line).getAsJsonObject();
                    } catch (Exception e) {
                        continue; // not a JSON event (e.g. a warning printed to stdout)
                    }
                    onEdt(() -> handle(ev));
                }
            }
            int exit = p.waitFor();
            errReader.join(2000);
            onEdt(() -> finish(exit));
        } catch (Exception e) {
            LOG.warn("Claude process failed", e);
            onEdt(() -> fail("Could not run Claude CLI: " + e.getMessage()
                    + "\nSet the path under Settings → Tools → Claude Threads."));
        } finally {
            onEdt(() -> onFinished.accept(this));
        }
    }

    private void drainStderr(Process p) {
        try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getErrorStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = r.readLine()) != null) {
                synchronized (stderr) {
                    if (stderr.length() < 10_000) stderr.append(line).append('\n');
                }
            }
        } catch (IOException ignored) {
        }
    }

    private void finish(int exitCode) {
        if (!turn.isActive()) return; // already finished by a result event or cancelled
        String err;
        synchronized (stderr) {
            err = stderr.toString().trim();
        }
        fail("Claude exited with code " + exitCode + (err.isEmpty() ? "" : ":\n" + err));
    }

    private void fail(String message) {
        if (!turn.isActive()) return;
        turn.status = Turn.Status.ERROR;
        turn.finishedAt = System.currentTimeMillis();
        turn.activity = null;
        closeOpenTools("Interrupted");
        turn.segments.add(new Segment(Segment.Kind.ERROR, message));
        thread.unread = true;
        thread.fireChanged();
    }

    // ---------------------------------------------------------------- event handling (EDT)

    private void handle(JsonObject ev) {
        if (!turn.isActive()) return;
        String type = str(ev, "type");
        boolean fromSubagent = ev.has("parent_tool_use_id") && !ev.get("parent_tool_use_id").isJsonNull();
        switch (type) {
            case "system" -> {
                String sub = str(ev, "subtype");
                if ("init".equals(sub)) {
                    turn.sessionId = str(ev, "session_id");
                    turn.activity = "Thinking…";
                } else if ("status".equals(sub) && "requesting".equals(str(ev, "status")) && !fromSubagent) {
                    turn.activity = "Thinking…";
                }
            }
            case "stream_event" -> {
                if (!fromSubagent) handleStreamEvent(ev);
            }
            case "assistant" -> handleAssistant(ev, fromSubagent);
            case "user" -> handleToolResults(ev);
            case "result" -> handleResult(ev);
            default -> { return; }
        }
        thread.fireChanged();
    }

    private void handleStreamEvent(JsonObject ev) {
        JsonObject e = obj(ev, "event");
        if (e == null) return;
        String msgId = str(ev, "api_message_id");
        int index = e.has("index") ? e.get("index").getAsInt() : -1;
        switch (str(e, "type")) {
            case "content_block_start" -> {
                JsonObject block = obj(e, "content_block");
                if (block == null) return;
                String bt = str(block, "type");
                Segment seg;
                switch (bt) {
                    case "text" -> seg = new Segment(Segment.Kind.TEXT, "");
                    case "thinking" -> {
                        seg = new Segment(Segment.Kind.THINKING, "");
                        turn.activity = "Thinking…";
                    }
                    case "tool_use", "server_tool_use" -> {
                        seg = new Segment(Segment.Kind.TOOL, "");
                        seg.toolId = str(block, "id");
                        seg.toolName = str(block, "name");
                        turn.activity = seg.toolName + "…";
                    }
                    default -> { return; }
                }
                seg.messageId = msgId;
                seg.blockIndex = index;
                turn.segments.add(seg);
            }
            case "content_block_delta" -> {
                Segment seg = findBlock(msgId, index);
                JsonObject d = obj(e, "delta");
                if (seg == null || d == null || seg.complete) return;
                switch (str(d, "type")) {
                    case "text_delta" -> { seg.text += str(d, "text"); turn.activity = "Writing…"; }
                    case "thinking_delta" -> seg.text += str(d, "thinking");
                    case "input_json_delta" -> seg.toolInput += str(d, "partial_json");
                    default -> { return; }
                }
                seg.touch();
            }
            default -> { }
        }
    }

    private void handleAssistant(JsonObject ev, boolean fromSubagent) {
        JsonObject msg = obj(ev, "message");
        if (msg == null) return;
        JsonArray content = msg.has("content") && msg.get("content").isJsonArray() ? msg.getAsJsonArray("content") : null;
        if (content == null) return;
        if (fromSubagent) {
            // Don't clutter the main thread with subagent internals; just surface what it's doing.
            for (JsonElement el : content) {
                JsonObject b = el.getAsJsonObject();
                if ("tool_use".equals(str(b, "type"))) {
                    turn.activity = "Subagent → " + str(b, "name") + summarizeInput(str(b, "name"), obj(b, "input"));
                }
            }
            return;
        }
        String msgId = str(msg, "id");
        for (JsonElement el : content) {
            JsonObject b = el.getAsJsonObject();
            switch (str(b, "type")) {
                case "text" -> completeText(Segment.Kind.TEXT, msgId, str(b, "text"));
                case "thinking" -> completeText(Segment.Kind.THINKING, msgId, str(b, "thinking"));
                case "tool_use", "server_tool_use" -> {
                    String id = str(b, "id");
                    Segment seg = findTool(id);
                    if (seg == null) {
                        seg = new Segment(Segment.Kind.TOOL, "");
                        seg.toolId = id;
                        seg.messageId = msgId;
                        turn.segments.add(seg);
                    }
                    seg.toolName = str(b, "name");
                    JsonObject input = obj(b, "input");
                    seg.toolInput = input == null ? "" : PRETTY.toJson(input);
                    seg.text = summarizeInput(seg.toolName, input);
                    seg.complete = true;
                    seg.touch();
                    turn.activity = seg.toolName + seg.text;
                }
                default -> { }
            }
        }
    }

    private void completeText(Segment.Kind kind, String msgId, String text) {
        Segment seg = null;
        for (Segment s : turn.segments) {
            if (s.kind == kind && !s.complete && msgId != null && msgId.equals(s.messageId)) {
                seg = s;
                break;
            }
        }
        if (seg == null) {
            if (text == null || text.isBlank()) return;
            seg = new Segment(kind, "");
            seg.messageId = msgId;
            turn.segments.add(seg);
        }
        seg.text = text;
        seg.complete = true;
        seg.touch();
    }

    private void handleToolResults(JsonObject ev) {
        JsonObject msg = obj(ev, "message");
        if (msg == null || !msg.has("content") || !msg.get("content").isJsonArray()) return;
        for (JsonElement el : msg.getAsJsonArray("content")) {
            JsonObject b = el.getAsJsonObject();
            if (!"tool_result".equals(str(b, "type"))) continue;
            Segment seg = findTool(str(b, "tool_use_id"));
            if (seg == null) continue;
            seg.toolResult = StringUtil.first(flattenContent(b.get("content")), MAX_RESULT_CHARS, true);
            seg.toolError = b.has("is_error") && b.get("is_error").getAsBoolean();
            seg.touch();
            turn.activity = "Thinking…";
        }
    }

    private void handleResult(JsonObject ev) {
        if (ev.has("total_cost_usd")) turn.costUsd = ev.get("total_cost_usd").getAsDouble();
        String sid = str(ev, "session_id");
        if (!sid.isEmpty()) turn.sessionId = sid;
        turn.finishedAt = System.currentTimeMillis();
        turn.activity = null;
        boolean isError = ev.has("is_error") && ev.get("is_error").getAsBoolean();
        if (ev.has("permission_denials") && ev.get("permission_denials").isJsonArray()
                && !ev.getAsJsonArray("permission_denials").isEmpty()) {
            List<String> names = new ArrayList<>();
            for (JsonElement d : ev.getAsJsonArray("permission_denials")) {
                if (d.isJsonObject()) names.add(str(d.getAsJsonObject(), "tool_name"));
            }
            turn.segments.add(new Segment(Segment.Kind.INFO, "Permission denied for: " + String.join(", ", names)
                    + ". Switch the thread's permission mode (e.g. \"acceptEdits\" or \"bypassPermissions\") and edit/resend to allow it."));
        }
        closeOpenTools("No result");
        if (isError) {
            turn.status = Turn.Status.ERROR;
            String result = str(ev, "result");
            turn.segments.add(new Segment(Segment.Kind.ERROR, result.isEmpty() ? "Claude reported an error (" + str(ev, "subtype") + ")" : result));
        } else {
            turn.status = Turn.Status.DONE;
        }
        thread.unread = true;
    }

    private void closeOpenTools(String why) {
        for (Segment s : turn.segments) {
            if (s.kind == Segment.Kind.TOOL && s.toolResult == null) {
                s.toolResult = why;
                s.toolError = true;
                s.touch();
            }
            if (!s.complete) {
                s.complete = true;
                s.touch();
            }
        }
    }

    private Segment findBlock(String msgId, int index) {
        for (int i = turn.segments.size() - 1; i >= 0; i--) {
            Segment s = turn.segments.get(i);
            if (s.blockIndex == index && msgId != null && msgId.equals(s.messageId)) return s;
        }
        return null;
    }

    private Segment findTool(String id) {
        if (id == null) return null;
        for (Segment s : turn.segments) {
            if (s.kind == Segment.Kind.TOOL && id.equals(s.toolId)) return s;
        }
        return null;
    }

    // ---------------------------------------------------------------- helpers

    /** A one-line description of a tool call, e.g. ": npm test" for Bash. */
    public static String summarizeInput(String tool, JsonObject input) {
        if (input == null) return "";
        for (String key : new String[]{"command", "file_path", "notebook_path", "pattern", "url", "query", "description", "prompt", "path"}) {
            if (input.has(key) && input.get(key).isJsonPrimitive()) {
                String v = input.get(key).getAsString().replace('\n', ' ').trim();
                return ": " + StringUtil.first(v, 120, true);
            }
        }
        return "";
    }

    private static String flattenContent(JsonElement c) {
        if (c == null || c.isJsonNull()) return "";
        if (c.isJsonPrimitive()) return c.getAsString();
        if (c.isJsonArray()) {
            StringBuilder sb = new StringBuilder();
            for (JsonElement e : c.getAsJsonArray()) {
                if (e.isJsonObject()) {
                    JsonObject o = e.getAsJsonObject();
                    if (o.has("text")) sb.append(o.get("text").getAsString());
                    else if ("image".equals(str(o, "type"))) sb.append("[image]");
                } else if (e.isJsonPrimitive()) {
                    sb.append(e.getAsString());
                }
                sb.append('\n');
            }
            return sb.toString().trim();
        }
        return c.toString();
    }

    private static String str(JsonObject o, String key) {
        if (o == null || !o.has(key) || o.get(key).isJsonNull() || !o.get(key).isJsonPrimitive()) return "";
        return o.get(key).getAsString();
    }

    private static JsonObject obj(JsonObject o, String key) {
        return o != null && o.has(key) && o.get(key).isJsonObject() ? o.getAsJsonObject(key) : null;
    }

    private static void onEdt(Runnable r) {
        ApplicationManager.getApplication().invokeLater(r, ModalityState.any());
    }
}
