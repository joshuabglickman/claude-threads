package dev.claudethreads.model;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * One conversation with Claude. Each thread runs its own Claude Code process, so many threads can work in parallel.
 * All fields are mutated on the EDT only.
 */
public final class ChatThread {
    public String id = UUID.randomUUID().toString();
    public String title = "New thread";
    public final List<Turn> turns = new ArrayList<>();
    public String model = "";
    public String permissionMode = "acceptEdits";
    public long createdAt = System.currentTimeMillis();
    /** Bumped whenever the turn list itself changes (append, truncate), so views know to rebuild. */
    public transient long structureRevision;
    /** True when the thread has news the user hasn't looked at. */
    public boolean unread;

    public transient List<Runnable> listeners;

    public List<Runnable> listeners() {
        if (listeners == null) listeners = new CopyOnWriteArrayList<>();
        return listeners;
    }

    public void fireChanged() {
        for (Runnable l : listeners()) l.run();
    }

    public Turn lastTurn() {
        return turns.isEmpty() ? null : turns.get(turns.size() - 1);
    }

    public boolean isRunning() {
        Turn t = lastTurn();
        return t != null && t.isActive();
    }

    /** Session the next message should continue from. */
    public String continuationSessionId() {
        Turn t = lastTurn();
        if (t == null) return null;
        return t.sessionId != null ? t.sessionId : t.parentSessionId;
    }

    public double totalCost() {
        double c = 0;
        for (Turn t : turns) c += t.costUsd;
        return c;
    }
}
