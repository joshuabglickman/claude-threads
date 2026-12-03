package dev.claudethreads.model;

/** One visible piece of an assistant response: text, thinking, a tool call, or a status note. */
public final class Segment {
    public enum Kind { TEXT, THINKING, TOOL, INFO, ERROR }

    public Kind kind;
    public String text = "";
    /** API message id this segment came from (used to reconcile streamed and final blocks). */
    public String messageId;
    public int blockIndex = -1;
    /** True once the complete block arrived (streamed text is replaced by the final text). */
    public boolean complete;

    // Tool calls
    public String toolId;
    public String toolName;
    public String toolInput = "";
    public String toolResult;
    public boolean toolError;

    /** Bumped on every change so views can cheaply tell whether to re-render. */
    public transient long revision;

    public Segment() {}

    public Segment(Kind kind, String text) {
        this.kind = kind;
        this.text = text;
    }

    public boolean toolFinished() {
        return toolResult != null;
    }

    public void touch() {
        revision++;
    }
}
