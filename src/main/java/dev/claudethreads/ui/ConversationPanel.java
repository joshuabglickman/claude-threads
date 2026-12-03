package dev.claudethreads.ui;

import com.intellij.icons.AllIcons;
import com.intellij.openapi.Disposable;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.ui.ComboBox;
import com.intellij.openapi.util.Disposer;
import com.intellij.ui.components.JBLabel;
import com.intellij.ui.components.JBScrollPane;
import com.intellij.ui.components.JBTextArea;
import com.intellij.util.ui.JBFont;
import com.intellij.util.ui.JBUI;
import com.intellij.util.ui.UIUtil;
import dev.claudethreads.ThreadManager;
import dev.claudethreads.model.ChatThread;
import dev.claudethreads.settings.ClaudeSettingsConfigurable;

import javax.swing.*;
import java.awt.*;
import java.awt.event.ActionEvent;
import java.awt.event.InputEvent;
import java.awt.event.KeyEvent;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Supplier;

/** The right-hand side: the scrollable conversation of the selected thread plus the message box. */
public final class ConversationPanel extends JPanel implements Disposable {
    private final Project project;
    private final Supplier<ChatThread> createThread;
    private ChatThread thread;
    private final Runnable threadListener = this::markDirty;

    private final ScrollablePanel messages = new ScrollablePanel(new StackLayout(JBUI.scale(14)));
    private final JBScrollPane scroll = new JBScrollPane(messages);
    private final List<TurnView> turnViews = new ArrayList<>();
    private final JBLabel title = new JBLabel();
    private final ComboBox<String> model = new ComboBox<>(ClaudeSettingsConfigurable.MODELS);
    private final ComboBox<String> permission = new ComboBox<>(ClaudeSettingsConfigurable.PERMISSION_MODES);
    private final JBTextArea input = new JBTextArea(3, 20);
    private final JButton send = new JButton("Send", AllIcons.Actions.Execute);
    private final JButton stop = new JButton("Stop", AllIcons.Actions.Suspend);
    private final JComponent emptyState;
    private volatile boolean dirty = true;
    private boolean syncingCombos;
    private final Timer timer;
    private int tick;

    public ConversationPanel(Project project, Supplier<ChatThread> createThread) {
        super(new BorderLayout());
        this.project = project;
        this.createThread = createThread;

        // Header: thread title + per-thread model / permission mode.
        JPanel header = new JPanel(new BorderLayout(8, 0));
        header.setBorder(JBUI.Borders.compound(JBUI.Borders.customLineBottom(JBUI.CurrentTheme.ToolWindow.borderColor()),
                JBUI.Borders.empty(4, 8)));
        title.setFont(JBFont.label().asBold());
        header.add(title, BorderLayout.CENTER);
        JPanel opts = new JPanel(new FlowLayout(FlowLayout.RIGHT, 4, 0));
        model.setEditable(true);
        model.setToolTipText("Model for this thread (empty = Claude Code default)");
        model.setPrototypeDisplayValue("sonnet-xx");
        permission.setToolTipText("Permission mode for this thread's next message");
        opts.add(new JBLabel("Model:"));
        opts.add(model);
        opts.add(new JBLabel("Permissions:"));
        opts.add(permission);
        header.add(opts, BorderLayout.EAST);
        model.addActionListener(e -> {
            if (!syncingCombos && thread != null) {
                Object v = model.getEditor().getItem();
                thread.model = v == null ? "" : v.toString().trim();
            }
        });
        permission.addActionListener(e -> {
            if (!syncingCombos && thread != null) thread.permissionMode = (String) permission.getSelectedItem();
        });

        // Messages.
        messages.setBorder(JBUI.Borders.empty(10, 12));
        messages.setBackground(UIUtil.getPanelBackground());
        scroll.setBorder(JBUI.Borders.empty());
        scroll.setHorizontalScrollBarPolicy(ScrollPaneConstants.HORIZONTAL_SCROLLBAR_NEVER);
        scroll.getVerticalScrollBar().setUnitIncrement(JBUI.scale(24));

        JBLabel empty = new JBLabel("<html><center><b>Claude Threads</b><br><br>Type a message below to start a new thread.<br>"
                + "Each thread runs its own Claude in parallel.</center></html>", SwingConstants.CENTER);
        empty.setForeground(Ui.MUTED);
        emptyState = empty;

        // Input.
        input.setLineWrap(true);
        input.setWrapStyleWord(true);
        input.setFont(JBFont.label());
        input.getEmptyText().setText("Message Claude…  (Enter to send, Shift+Enter for newline)");
        input.getInputMap().put(KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, 0), "send");
        input.getInputMap().put(KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, InputEvent.SHIFT_DOWN_MASK), "newline");
        input.getActionMap().put("send", new AbstractAction() {
            @Override public void actionPerformed(ActionEvent e) { sendInput(); }
        });
        input.getActionMap().put("newline", new AbstractAction() {
            @Override public void actionPerformed(ActionEvent e) { input.replaceSelection("\n"); }
        });
        send.addActionListener(e -> sendInput());
        stop.addActionListener(e -> {
            if (thread != null) ThreadManager.getInstance(project).cancel(thread);
        });
        JBScrollPane inputScroll = new JBScrollPane(input);
        inputScroll.setPreferredSize(JBUI.size(200, 80));
        JPanel buttons = new JPanel(new FlowLayout(FlowLayout.RIGHT, 4, 0));
        buttons.add(stop);
        buttons.add(send);
        JPanel bottom = new JPanel(new BorderLayout(0, 4));
        bottom.setBorder(JBUI.Borders.compound(JBUI.Borders.customLineTop(JBUI.CurrentTheme.ToolWindow.borderColor()),
                JBUI.Borders.empty(6, 8)));
        bottom.add(inputScroll, BorderLayout.CENTER);
        bottom.add(buttons, BorderLayout.SOUTH);

        add(header, BorderLayout.NORTH);
        add(scroll, BorderLayout.CENTER);
        add(bottom, BorderLayout.SOUTH);

        timer = new Timer(80, e -> onTick());
        timer.start();
        setThread(null);
    }

    public void setThread(ChatThread t) {
        if (thread != null) thread.listeners().remove(threadListener);
        thread = t;
        if (thread != null) {
            thread.listeners().add(threadListener);
            thread.unread = false;
        }
        rebuild();
        scrollToBottom();
    }

    public ChatThread thread() {
        return thread;
    }

    public void focusInput() {
        input.requestFocusInWindow();
    }

    public void insertText(String text) {
        input.replaceSelection(text);
        input.requestFocusInWindow();
    }

    private void sendInput() {
        String text = input.getText();
        if (text.isBlank()) return;
        ChatThread t = thread;
        if (t == null || t.isRunning()) {
            // Busy thread: start a parallel one rather than blocking the user.
            t = createThread.get();
            t.model = thread != null ? thread.model : t.model;
            t.permissionMode = thread != null ? thread.permissionMode : t.permissionMode;
        }
        ThreadManager.getInstance(project).send(t, text);
        input.setText("");
        if (t != thread) setThread(t);
        scrollToBottom();
    }

    private void markDirty() {
        dirty = true;
    }

    private void onTick() {
        tick++;
        boolean running = thread != null && thread.isRunning();
        if (dirty || (running && tick % 6 == 0)) {
            dirty = false;
            sync();
        }
    }

    private void rebuild() {
        messages.removeAll();
        turnViews.clear();
        sync();
    }

    private void sync() {
        boolean atBottom = isAtBottom();
        boolean changed = false;
        if (thread == null || thread.turns.isEmpty()) {
            if (messages.getComponentCount() != 1 || messages.getComponent(0) != emptyState) {
                messages.removeAll();
                turnViews.clear();
                messages.add(emptyState);
                changed = true;
            }
        } else {
            if (messages.getComponentCount() > 0 && messages.getComponent(0) == emptyState) messages.removeAll();
            // Drop views whose turns were removed or replaced (after an edit).
            int keep = 0;
            while (keep < turnViews.size() && keep < thread.turns.size() && turnViews.get(keep).turn == thread.turns.get(keep)) keep++;
            while (turnViews.size() > keep) {
                messages.remove(turnViews.remove(turnViews.size() - 1).component());
                changed = true;
            }
            for (int i = turnViews.size(); i < thread.turns.size(); i++) {
                TurnView v = new TurnView(project, thread, thread.turns.get(i), i);
                turnViews.add(v);
                messages.add(v.component());
                changed = true;
            }
            for (TurnView v : turnViews) changed |= v.sync();
        }
        syncControls();
        if (changed) {
            messages.revalidate();
            messages.repaint();
            if (atBottom) scrollToBottom();
        }
    }

    private void syncControls() {
        boolean has = thread != null;
        boolean running = has && thread.isRunning();
        String t = has ? thread.title : "No thread selected";
        if (has && thread.totalCost() > 0) t += "   ·   " + Ui.formatCost(thread.totalCost());
        if (!t.equals(title.getText())) title.setText(t);
        stop.setVisible(running);
        send.setText(running ? "Send in new thread" : "Send");
        send.setToolTipText(running ? "This thread is busy; the message will start a new parallel thread" : null);
        syncingCombos = true;
        try {
            String m = has ? thread.model : "";
            if (!model.isPopupVisible() && !model.getEditor().getEditorComponent().hasFocus()
                    && !String.valueOf(model.getEditor().getItem()).equals(m)) model.setSelectedItem(m);
            String p = has ? thread.permissionMode : "acceptEdits";
            if (!p.equals(permission.getSelectedItem())) permission.setSelectedItem(p);
        } finally {
            syncingCombos = false;
        }
    }

    private boolean isAtBottom() {
        JScrollBar bar = scroll.getVerticalScrollBar();
        return bar.getValue() + bar.getVisibleAmount() >= bar.getMaximum() - JBUI.scale(40);
    }

    private void scrollToBottom() {
        SwingUtilities.invokeLater(() -> {
            messages.validate();
            JScrollBar bar = scroll.getVerticalScrollBar();
            bar.setValue(bar.getMaximum());
        });
    }

    @Override
    public void dispose() {
        timer.stop();
        if (thread != null) thread.listeners().remove(threadListener);
    }

    public void registerDisposable(Disposable parent) {
        Disposer.register(parent, this);
    }
}
