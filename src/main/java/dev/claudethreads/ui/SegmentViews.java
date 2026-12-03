package dev.claudethreads.ui;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.intellij.diff.DiffContentFactory;
import com.intellij.diff.DiffManager;
import com.intellij.diff.requests.SimpleDiffRequest;
import com.intellij.icons.AllIcons;
import com.intellij.openapi.fileEditor.FileEditorManager;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.util.text.StringUtil;
import com.intellij.openapi.vfs.LocalFileSystem;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.ui.AnimatedIcon;
import com.intellij.ui.JBColor;
import com.intellij.ui.components.ActionLink;
import com.intellij.ui.components.JBLabel;
import com.intellij.util.ui.JBFont;
import com.intellij.util.ui.JBUI;
import dev.claudethreads.model.Segment;

import javax.swing.*;
import java.awt.*;
import java.awt.event.MouseAdapter;
import java.awt.event.MouseEvent;
import java.io.File;

/** Swing views for each kind of {@link Segment}. */
final class SegmentViews {
    private SegmentViews() {}

    abstract static class View {
        final Segment segment;
        long renderedRevision = -1;
        boolean renderedComplete;

        View(Segment segment) {
            this.segment = segment;
        }

        abstract JComponent component();

        /** Re-renders if the segment changed; returns true if anything changed. */
        boolean sync() {
            if (renderedRevision == segment.revision && renderedComplete == segment.complete) return false;
            renderedRevision = segment.revision;
            renderedComplete = segment.complete;
            render();
            return true;
        }

        abstract void render();
    }

    static View create(Project project, Segment s) {
        return switch (s.kind) {
            case TEXT -> new TextView(s);
            case THINKING -> new ThinkingView(s);
            case TOOL -> new ToolView(project, s);
            case INFO -> new NoteView(s, false);
            case ERROR -> new NoteView(s, true);
        };
    }

    // ------------------------------------------------------------------------------------------------ text

    static final class TextView extends View {
        private final JEditorPane pane = Ui.htmlPane();

        TextView(Segment s) {
            super(s);
        }

        @Override JComponent component() { return pane; }

        @Override
        void render() {
            String text = segment.text;
            if (!segment.complete) text += " ▍";
            pane.setText("<html><body>" + Markdown.toHtml(text) + "</body></html>");
        }
    }

    static final class NoteView extends View {
        private final JPanel panel;
        private final JTextArea area;

        NoteView(Segment s, boolean error) {
            super(s);
            area = Ui.wrappingText("", error ? JBFont.label() : JBFont.label().asItalic());
            area.setForeground(error ? JBColor.RED : Ui.MUTED);
            panel = error ? new RoundedPanel(new StackLayout(0), Ui.ERROR_BG, null) : new JPanel(new StackLayout(0));
            panel.setOpaque(false);
            panel.setBorder(error ? JBUI.Borders.empty(6, 8) : JBUI.Borders.empty());
            panel.add(area);
        }

        @Override JComponent component() { return panel; }

        @Override void render() { area.setText(segment.text); }
    }

    // ------------------------------------------------------------------------------------------------ collapsible cards

    /** A bordered card with a one-line clickable header and hidden details. */
    abstract static class CardView extends View {
        final RoundedPanel card = new RoundedPanel(new StackLayout(4), null, Ui.CARD_BORDER);
        final JPanel header = new JPanel(new BorderLayout(6, 0));
        final JBLabel title = new JBLabel();
        final JBLabel chevron = new JBLabel(AllIcons.General.ArrowRight);
        final JPanel actions = new JPanel(new FlowLayout(FlowLayout.RIGHT, 8, 0));
        final JTextArea details = Ui.wrappingText("", Ui.monoFont());
        boolean expanded;

        CardView(Segment s) {
            super(s);
            card.setBorder(JBUI.Borders.empty(5, 8));
            header.setOpaque(false);
            actions.setOpaque(false);
            JPanel west = new JPanel(new FlowLayout(FlowLayout.LEFT, 4, 0));
            west.setOpaque(false);
            west.add(chevron);
            header.add(west, BorderLayout.WEST);
            header.add(title, BorderLayout.CENTER);
            header.add(actions, BorderLayout.EAST);
            header.setCursor(Cursor.getPredefinedCursor(Cursor.HAND_CURSOR));
            MouseAdapter toggle = new MouseAdapter() {
                @Override public void mouseClicked(MouseEvent e) { setExpanded(!expanded); }
            };
            header.addMouseListener(toggle);
            title.addMouseListener(toggle);
            chevron.addMouseListener(toggle);
            details.setVisible(false);
            details.setBorder(JBUI.Borders.empty(4, 4, 2, 4));
            card.add(header);
            card.add(details);
        }

        void setExpanded(boolean e) {
            expanded = e;
            chevron.setIcon(e ? AllIcons.General.ArrowDown : AllIcons.General.ArrowRight);
            details.setVisible(e);
            if (e) details.setText(detailText());
            card.revalidate();
            card.repaint();
        }

        abstract String detailText();

        @Override JComponent component() { return card; }
    }

    static final class ThinkingView extends CardView {
        ThinkingView(Segment s) {
            super(s);
            title.setForeground(Ui.MUTED);
            title.setFont(JBFont.label().asItalic());
        }

        @Override
        void render() {
            String first = StringUtil.first(segment.text.strip().replace('\n', ' '), 100, true);
            title.setText(segment.complete ? "Thought" + (first.isEmpty() ? "" : ": " + first) : "Thinking…");
            title.setIcon(segment.complete ? AllIcons.Actions.IntentionBulbGrey : new AnimatedIcon.Default());
            if (expanded) details.setText(detailText());
        }

        @Override String detailText() { return segment.text; }
    }

    static final class ToolView extends CardView {
        private final Project project;
        private boolean actionsBuilt;

        ToolView(Project project, Segment s) {
            super(s);
            this.project = project;
            details.setBackground(Ui.codeBackground());
            details.setOpaque(true);
        }

        @Override
        void render() {
            String name = StringUtil.notNullize(segment.toolName, "Tool");
            String summary = StringUtil.notNullize(segment.text);
            if (summary.startsWith(": ")) summary = summary.substring(2);
            title.setText("<html><b>" + Markdown.esc(name) + "</b>&nbsp; <span style='color:"
                    + com.intellij.ui.ColorUtil.toHtmlColor(Ui.MUTED) + "'>" + Markdown.esc(summary) + "</span></html>");
            Icon icon;
            if (!segment.toolFinished()) icon = new AnimatedIcon.Default();
            else if (segment.toolError) icon = AllIcons.General.Error;
            else icon = AllIcons.Actions.Checked;
            title.setIcon(icon);
            if (segment.complete && !actionsBuilt) buildActions();
            if (expanded) details.setText(detailText());
        }

        private JsonObject input() {
            try {
                JsonElement e = JsonParser.parseString(segment.toolInput);
                return e.isJsonObject() ? e.getAsJsonObject() : null;
            } catch (Exception ex) {
                return null;
            }
        }

        private void buildActions() {
            actionsBuilt = true;
            JsonObject in = input();
            if (in == null) return;
            String path = in.has("file_path") ? in.get("file_path").getAsString()
                    : in.has("notebook_path") ? in.get("notebook_path").getAsString() : null;
            if (path != null) {
                actions.add(new ActionLink("Open", (java.awt.event.ActionListener) e -> openFile(path)));
            }
            if ("Edit".equals(segment.toolName) && in.has("old_string") && in.has("new_string")) {
                String before = in.get("old_string").getAsString();
                String after = in.get("new_string").getAsString();
                actions.add(new ActionLink("Diff", (java.awt.event.ActionListener) e -> showDiff(path, before, after)));
            }
            actions.revalidate();
        }

        private void openFile(String path) {
            File f = new File(path);
            if (!f.isAbsolute() && project.getBasePath() != null) f = new File(project.getBasePath(), path);
            VirtualFile vf = LocalFileSystem.getInstance().refreshAndFindFileByIoFile(f);
            if (vf != null) FileEditorManager.getInstance(project).openFile(vf, true);
        }

        private void showDiff(String path, String before, String after) {
            DiffContentFactory f = DiffContentFactory.getInstance();
            String name = path == null ? "Edit" : new File(path).getName();
            SimpleDiffRequest req = new SimpleDiffRequest("Claude edit: " + name,
                    f.create(project, before), f.create(project, after), "Before", "After");
            DiffManager.getInstance().showDiff(project, req);
        }

        @Override
        String detailText() {
            StringBuilder sb = new StringBuilder();
            sb.append("▶ Input\n").append(segment.toolInput.isEmpty() ? "(streaming…)" : segment.toolInput);
            sb.append("\n\n◀ Output\n").append(segment.toolResult == null ? "(running…)" : segment.toolResult);
            return sb.toString();
        }
    }
}
