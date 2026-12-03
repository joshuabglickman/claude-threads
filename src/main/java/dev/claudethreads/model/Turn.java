package dev.claudethreads.model;

import java.util.ArrayList;
import java.util.List;

/** A user message and everything Claude did in response to it. */
public final class Turn {
    public enum Status { QUEUED, RUNNING, DONE, ERROR, CANCELLED, INTERRUPTED }

    public String userText;
    /** Session this turn resumed from (null for the first turn). Editing this turn forks from here again. */
    public String parentSessionId;
    /** Session produced by this turn (a fork of the parent), used to continue the conversation. */
    public String sessionId;
    public final List<Segment> segments = new ArrayList<>();
    public Status status = Status.QUEUED;
    public long startedAt;
    public long finishedAt;
    public double costUsd;
    /** Short description of what Claude is doing right now, e.g. "Bash: npm test". */
    public transient String activity;

    public Turn() {}

    public Turn(String userText, String parentSessionId) {
        this.userText = userText;
        this.parentSessionId = parentSessionId;
    }

    public boolean isActive() {
        return status == Status.RUNNING || status == Status.QUEUED;
    }
}
