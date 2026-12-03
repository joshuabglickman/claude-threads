package dev.claudethreads.ui;

import com.intellij.icons.AllIcons;
import com.intellij.openapi.actionSystem.*;
import com.intellij.openapi.options.ShowSettingsUtil;
import com.intellij.openapi.project.DumbAwareAction;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.ui.Messages;
import com.intellij.ui.AnimatedIcon;
import com.intellij.ui.CollectionListModel;
import com.intellij.ui.JBColor;
import com.intellij.ui.components.JBLabel;
import com.intellij.ui.components.JBList;
import com.intellij.ui.components.JBScrollPane;
import com.intellij.util.text.DateFormatUtil;
import com.intellij.util.ui.EmptyIcon;
import com.intellij.util.ui.JBFont;
import com.intellij.util.ui.JBUI;
import com.intellij.util.ui.UIUtil;
import dev.claudethreads.ThreadManager;
import dev.claudethreads.model.ChatThread;
import dev.claudethreads.model.Turn;
import dev.claudethreads.settings.ClaudeSettingsConfigurable;
import org.jetbrains.annotations.NotNull;

import javax.swing.*;
import java.awt.*;
import java.awt.event.MouseAdapter;
import java.awt.event.MouseEvent;
import java.util.List;
import java.util.function.Consumer;

/** Left-hand list of threads: live status of every thread, with stop buttons for running ones. */
public final class ThreadListPanel extends JPanel {
    private static final int STOP_ZONE = 30;

    private final Project project;
    private final CollectionListModel<ChatThread> model = new CollectionListModel<>();
    private final JBList<ChatThread> list = new JBList<>(model);
    private final JBLabel summary = new JBLabel();
    private int hoverIndex = -1;

    public ThreadListPanel(Project project, Consumer<ChatThread> onSelect, Runnable onNew) {
        super(new BorderLayout());
        this.project = project;
        ThreadManager mgr = ThreadManager.getInstance(project);

        DefaultActionGroup group = new DefaultActionGroup();
        group.add(new DumbAwareAction("New Thread", "Start a new conversation", AllIcons.General.Add) {
            @Override public void actionPerformed(@NotNull AnActionEvent e) { onNew.run(); }
        });
        group.add(new DumbAwareAction("Stop Thread", "Cancel the selected thread's running request", AllIcons.Actions.Suspend) {
            @Override public void actionPerformed(@NotNull AnActionEvent e) {
                ChatThread t = list.getSelectedValue();
                if (t != null) mgr.cancel(t);
            }
            @Override public void update(@NotNull AnActionEvent e) {
                ChatThread t = list.getSelectedValue();
                e.getPresentation().setEnabled(t != null && t.isRunning());
            }
            @Override public @NotNull ActionUpdateThread getActionUpdateThread() { return ActionUpdateThread.EDT; }
        });
        group.add(new DumbAwareAction("Stop All Threads", "Cancel every running thread", AllIcons.Actions.StopRefresh) {
            @Override public void actionPerformed(@NotNull AnActionEvent e) { mgr.cancelAll(); }
            @Override public void update(@NotNull AnActionEvent e) { e.getPresentation().setEnabled(mgr.runningCount() > 0); }
            @Override public @NotNull ActionUpdateThread getActionUpdateThread() { return ActionUpdateThread.EDT; }
        });
        group.add(new DumbAwareAction("Delete Thread", "Delete the selected thread", AllIcons.General.Remove) {
            @Override public void actionPerformed(@NotNull AnActionEvent e) {
                ChatThread t = list.getSelectedValue();
                if (t == null) return;
                if (Messages.showYesNoDialog(project, "Delete \"" + t.title + "\"?", "Delete Thread", null) == Messages.YES) {
                    mgr.deleteThread(t);
                }
            }
            @Override public void update(@NotNull AnActionEvent e) { e.getPresentation().setEnabled(list.getSelectedValue() != null); }
            @Override public @NotNull ActionUpdateThread getActionUpdateThread() { return ActionUpdateThread.EDT; }
        });
        group.addSeparator();
        group.add(new DumbAwareAction("Settings", "Claude Threads settings", AllIcons.General.Settings) {
            @Override public void actionPerformed(@NotNull AnActionEvent e) {
                ShowSettingsUtil.getInstance().showSettingsDialog(project, ClaudeSettingsConfigurable.class);
            }
        });
        ActionToolbar toolbar = ActionManager.getInstance().createActionToolbar("ClaudeThreads.List", group, true);
        toolbar.setTargetComponent(this);

        list.setSelectionMode(ListSelectionModel.SINGLE_SELECTION);
        list.setCellRenderer(new Renderer());
        list.putClientProperty(AnimatedIcon.ANIMATION_IN_RENDERER_ALLOWED, true);
        list.getEmptyText().setText("No threads yet");
        list.addListSelectionListener(e -> {
            if (!e.getValueIsAdjusting()) onSelect.accept(list.getSelectedValue());
        });
        MouseAdapter mouse = new MouseAdapter() {
            @Override public void mouseClicked(MouseEvent e) {
                int i = list.locationToIndex(e.getPoint());
                if (i < 0 || !list.getCellBounds(i, i).contains(e.getPoint())) return;
                ChatThread t = model.getElementAt(i);
                if (t.isRunning() && inStopZone(e, i)) {
                    mgr.cancel(t);
                    e.consume();
                }
            }
            @Override public void mouseMoved(MouseEvent e) {
                int i = list.locationToIndex(e.getPoint());
                hoverIndex = i;
                boolean overStop = i >= 0 && model.getElementAt(i).isRunning() && inStopZone(e, i);
                list.setCursor(Cursor.getPredefinedCursor(overStop ? Cursor.HAND_CURSOR : Cursor.DEFAULT_CURSOR));
                list.setToolTipText(overStop ? "Stop this thread" : null);
            }
            @Override public void mouseExited(MouseEvent e) { hoverIndex = -1; }
        };
        list.addMouseListener(mouse);
        list.addMouseMotionListener(mouse);

        summary.setFont(JBFont.small());
        summary.setForeground(Ui.MUTED);
        summary.setBorder(JBUI.Borders.empty(3, 8));

        JPanel top = new JPanel(new BorderLayout());
        top.add(toolbar.getComponent(), BorderLayout.CENTER);
        top.setBorder(JBUI.Borders.customLineBottom(JBUI.CurrentTheme.ToolWindow.borderColor()));
        add(top, BorderLayout.NORTH);
        JBScrollPane sp = new JBScrollPane(list);
        sp.setBorder(JBUI.Borders.empty());
        add(sp, BorderLayout.CENTER);
        add(summary, BorderLayout.SOUTH);
        refresh();
    }

    private boolean inStopZone(MouseEvent e, int index) {
        Rectangle r = list.getCellBounds(index, index);
        return e.getX() >= r.x + r.width - JBUI.scale(STOP_ZONE);
    }

    /** Re-syncs with the manager's threads, keeping the selection. Cheap enough to call on a timer. */
    public void refresh() {
        List<ChatThread> threads = ThreadManager.getInstance(project).threads();
        if (!threads.equals(model.getItems())) {
            ChatThread sel = list.getSelectedValue();
            model.replaceAll(threads);
            if (sel != null && threads.contains(sel)) list.setSelectedValue(sel, true);
        }
        int running = 0;
        for (ChatThread t : threads) if (t.isRunning()) running++;
        summary.setText(threads.size() + " thread" + (threads.size() == 1 ? "" : "s")
                + (running > 0 ? "  ·  " + running + " running" : ""));
        list.repaint();
    }

    public void select(ChatThread t) {
        list.setSelectedValue(t, true);
    }

    public ChatThread selected() {
        return list.getSelectedValue();
    }

    private final class Renderer extends JPanel implements ListCellRenderer<ChatThread> {
        private final JBLabel icon = new JBLabel();
        private final JBLabel title = new JBLabel();
        private final JBLabel subtitle = new JBLabel();
        private final JBLabel stopIcon = new JBLabel();

        Renderer() {
            super(new BorderLayout(JBUI.scale(6), 0));
            setBorder(JBUI.Borders.empty(5, 8, 5, 6));
            JPanel text = new JPanel(new GridLayout(2, 1, 0, JBUI.scale(1)));
            text.setOpaque(false);
            text.add(title);
            text.add(subtitle);
            subtitle.setFont(JBFont.small());
            icon.setVerticalAlignment(SwingConstants.TOP);
            add(icon, BorderLayout.WEST);
            add(text, BorderLayout.CENTER);
            add(stopIcon, BorderLayout.EAST);
        }

        @Override
        public Component getListCellRendererComponent(JList<? extends ChatThread> l, ChatThread t, int index,
                                                      boolean selected, boolean focused) {
            setBackground(selected ? UIUtil.getListSelectionBackground(l.hasFocus()) : UIUtil.getListBackground());
            Color fg = selected ? UIUtil.getListSelectionForeground(l.hasFocus()) : UIUtil.getListForeground();
            title.setForeground(fg);
            subtitle.setForeground(selected ? fg : Ui.MUTED);
            title.setText(t.title);
            title.setFont(t.unread && !t.isRunning() ? JBFont.label().asBold() : JBFont.label());

            Turn last = t.lastTurn();
            boolean running = t.isRunning();
            stopIcon.setIcon(running ? AllIcons.Actions.Suspend : null);
            if (last == null) {
                icon.setIcon(EmptyIcon.ICON_16);
                subtitle.setText("Empty");
            } else if (running) {
                icon.setIcon(AnimatedIcon.Default.INSTANCE);
                long elapsed = System.currentTimeMillis() - last.startedAt;
                subtitle.setText(Ui.formatDuration(elapsed) + "  ·  " + (last.activity == null ? "Working…" : last.activity));
            } else {
                icon.setIcon(switch (last.status) {
                    case DONE -> t.unread ? AllIcons.General.InspectionsOK : AllIcons.RunConfigurations.TestPassed;
                    case ERROR -> AllIcons.RunConfigurations.TestError;
                    default -> AllIcons.RunConfigurations.TestTerminated;
                });
                String when = last.finishedAt > 0 ? DateFormatUtil.formatPrettyDateTime(last.finishedAt) : "";
                String cost = Ui.formatCost(t.totalCost());
                subtitle.setText(t.turns.size() + " message" + (t.turns.size() == 1 ? "" : "s")
                        + (cost.isEmpty() ? "" : "  ·  " + cost) + (when.isEmpty() ? "" : "  ·  " + when)
                        + (last.status == Turn.Status.ERROR ? "  ·  failed" : last.status == Turn.Status.CANCELLED ? "  ·  cancelled" : ""));
            }
            if (t.unread && !running && !selected) subtitle.setForeground(JBColor.namedColor("Label.infoForeground", Ui.MUTED));
            return this;
        }
    }
}
