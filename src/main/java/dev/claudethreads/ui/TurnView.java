package dev.claudethreads.ui;

import com.intellij.icons.AllIcons;
import com.intellij.openapi.ide.CopyPasteManager;
import com.intellij.openapi.project.Project;
import com.intellij.ui.AnimatedIcon;
import com.intellij.ui.components.JBLabel;
import com.intellij.ui.components.JBTextArea;
import com.intellij.util.ui.JBFont;
import com.intellij.util.ui.JBUI;
import dev.claudethreads.ThreadManager;
import dev.claudethreads.model.ChatThread;
import dev.claudethreads.model.Segment;
import dev.claudethreads.model.Turn;

import javax.swing.*;
import java.awt.*;
import java.awt.datatransfer.StringSelection;
import java.awt.event.ActionEvent;
import java.awt.event.InputEvent;
import java.awt.event.KeyEvent;
import java.util.ArrayList;
import java.util.List;

/** One user message (editable) followed by Claude's streamed response and a status footer. */
final class TurnView {
    private final Project project;
    private final ChatThread thread;
    final Turn turn;
    private final int index;
    private final JPanel root = new JPanel(new StackLayout(JBUI.scale(6)));
    private final JPanel userCard = new RoundedPanel(new StackLayout(JBUI.scale(4)), Ui.USER_BG, null);
    private final JPanel segmentsPanel = new JPanel(new StackLayout(JBUI.scale(6)));
    private final JBLabel footer = new JBLabel();
    private final List<SegmentViews.View> views = new ArrayList<>();
    private boolean editing;
    private Turn.Status renderedStatus;
    private Icon footerIcon;

    TurnView(Project project, ChatThread thread, Turn turn, int index) {
        this.project = project;
        this.thread = thread;
        this.turn = turn;
        this.index = index;
        root.setOpaque(false);
        segmentsPanel.setOpaque(false);
        segmentsPanel.setBorder(JBUI.Borders.emptyLeft(4));
        footer.setForeground(Ui.MUTED);
        footer.setFont(JBFont.small());
        userCard.setBorder(JBUI.Borders.empty(6, 10, 8, 10));
        showUserMessage();
        root.add(userCard);
        root.add(segmentsPanel);
        root.add(footer);
    }

    JComponent component() {
        return root;
    }

    boolean isEditing() {
        return editing;
    }

    // ------------------------------------------------------------------------------------------------ user message

    private JPanel userHeader(JComponent... buttons) {
        JPanel header = new JPanel(new BorderLayout());
        header.setOpaque(false);
        JBLabel who = new JBLabel("You");
        who.setFont(JBFont.label().asBold());
        header.add(who, BorderLayout.WEST);
        JPanel btns = new JPanel(new FlowLayout(FlowLayout.RIGHT, 2, 0));
        btns.setOpaque(false);
        for (JComponent b : buttons) btns.add(b);
        header.add(btns, BorderLayout.EAST);
        return header;
    }

    private static JButton iconButton(Icon icon, String tooltip, Runnable action) {
        JButton b = new JButton(icon);
        b.setToolTipText(tooltip);
        b.setBorderPainted(false);
        b.setContentAreaFilled(false);
        b.setFocusable(false);
        b.setCursor(Cursor.getPredefinedCursor(Cursor.HAND_CURSOR));
        b.setPreferredSize(JBUI.size(22, 22));
        b.addActionListener(e -> action.run());
        return b;
    }

    private void showUserMessage() {
        editing = false;
        userCard.removeAll();
        JButton copy = iconButton(AllIcons.Actions.Copy, "Copy message",
                () -> CopyPasteManager.getInstance().setContents(new StringSelection(turn.userText)));
        JButton edit = iconButton(AllIcons.Actions.Edit,
                "Edit this message and re-run it (replaces this response and everything after it)", this::startEditing);
        userCard.add(userHeader(copy, edit));
        userCard.add(Ui.wrappingText(turn.userText, JBFont.label()));
        userCard.revalidate();
        userCard.repaint();
    }

    private void startEditing() {
        editing = true;
        userCard.removeAll();
        JBTextArea area = new JBTextArea(turn.userText);
        area.setLineWrap(true);
        area.setWrapStyleWord(true);
        area.setFont(JBFont.label());
        area.setBorder(JBUI.Borders.compound(JBUI.Borders.customLine(Ui.CARD_BORDER), JBUI.Borders.empty(4)));
        JButton resend = new JButton("Save & Resend", AllIcons.Actions.Execute);
        JButton cancel = new JButton("Cancel");
        Runnable doResend = () -> {
            String text = area.getText();
            if (text.isBlank()) return;
            ThreadManager.getInstance(project).editAndResend(thread, index, text);
        };
        resend.addActionListener(e -> doResend.run());
        cancel.addActionListener(e -> showUserMessage());
        area.getInputMap().put(KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, InputEvent.CTRL_DOWN_MASK), "resend");
        area.getActionMap().put("resend", new AbstractAction() {
            @Override public void actionPerformed(ActionEvent e) { doResend.run(); }
        });
        area.getInputMap().put(KeyStroke.getKeyStroke(KeyEvent.VK_ESCAPE, 0), "cancelEdit");
        area.getActionMap().put("cancelEdit", new AbstractAction() {
            @Override public void actionPerformed(ActionEvent e) { showUserMessage(); }
        });
        JPanel buttons = new JPanel(new FlowLayout(FlowLayout.RIGHT, 6, 0));
        buttons.setOpaque(false);
        JBLabel hint = new JBLabel("Ctrl+Enter to resend · Esc to cancel");
        hint.setFont(JBFont.small());
        hint.setForeground(Ui.MUTED);
        buttons.add(hint);
        buttons.add(cancel);
        buttons.add(resend);
        userCard.add(userHeader());
        userCard.add(area);
        userCard.add(buttons);
        userCard.revalidate();
        userCard.repaint();
        SwingUtilities.invokeLater(() -> {
            area.requestFocusInWindow();
            area.setCaretPosition(area.getText().length());
        });
    }

    // ------------------------------------------------------------------------------------------------ response

    /** Brings the view up to date with the model. Returns true if the layout may have changed. */
    boolean sync() {
        boolean changed = false;
        while (views.size() < turn.segments.size()) {
            Segment s = turn.segments.get(views.size());
            SegmentViews.View v = SegmentViews.create(project, s);
            views.add(v);
            segmentsPanel.add(v.component());
            changed = true;
        }
        for (SegmentViews.View v : views) changed |= v.sync();
        changed |= syncFooter();
        if (changed) {
            segmentsPanel.setVisible(!views.isEmpty());
            root.revalidate();
            root.repaint();
        }
        return changed;
    }

    private boolean syncFooter() {
        String text;
        Icon icon;
        switch (turn.status) {
            case QUEUED, RUNNING -> {
                long elapsed = System.currentTimeMillis() - (turn.startedAt == 0 ? System.currentTimeMillis() : turn.startedAt);
                text = (turn.activity == null ? "Working…" : turn.activity) + "  ·  " + Ui.formatDuration(elapsed);
                icon = footerIcon instanceof AnimatedIcon ? footerIcon : new AnimatedIcon.Default();
            }
            case DONE -> {
                text = "Done in " + Ui.formatDuration(turn.finishedAt - turn.startedAt) + suffixCost();
                icon = AllIcons.RunConfigurations.TestPassed;
            }
            case ERROR -> {
                text = "Failed after " + Ui.formatDuration(turn.finishedAt - turn.startedAt) + suffixCost();
                icon = AllIcons.RunConfigurations.TestError;
            }
            case CANCELLED -> {
                text = "Cancelled after " + Ui.formatDuration(turn.finishedAt - turn.startedAt);
                icon = AllIcons.RunConfigurations.TestTerminated;
            }
            default -> {
                text = "Interrupted";
                icon = AllIcons.RunConfigurations.TestTerminated;
            }
        }
        boolean changed = !text.equals(footer.getText()) || icon != footerIcon || renderedStatus != turn.status;
        if (changed) {
            footer.setText(text);
            footer.setIcon(icon);
            footerIcon = icon;
            renderedStatus = turn.status;
        }
        return changed;
    }

    private String suffixCost() {
        String c = Ui.formatCost(turn.costUsd);
        return c.isEmpty() ? "" : "  ·  " + c;
    }
}
