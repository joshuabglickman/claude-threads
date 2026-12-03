package dev.claudethreads.ui;

import com.intellij.ide.BrowserUtil;
import com.intellij.openapi.editor.colors.EditorColorsManager;
import com.intellij.openapi.editor.colors.EditorColorsScheme;
import com.intellij.ui.ColorUtil;
import com.intellij.ui.JBColor;
import com.intellij.util.ui.HTMLEditorKitBuilder;
import com.intellij.util.ui.JBFont;
import com.intellij.util.ui.JBUI;
import com.intellij.util.ui.UIUtil;

import javax.swing.*;
import javax.swing.event.HyperlinkEvent;
import javax.swing.text.html.HTMLEditorKit;
import javax.swing.text.html.StyleSheet;
import java.awt.*;

/** Shared factories and colors for the chat UI. */
public final class Ui {
    private Ui() {}

    public static final Color USER_BG = JBColor.namedColor("Claude.userMessageBackground",
            new JBColor(new Color(0xEEF3FB), new Color(0x2E3440)));
    public static final Color CARD_BORDER = JBColor.namedColor("Claude.cardBorder", JBColor.border());
    public static final Color ERROR_BG = new JBColor(new Color(0xFDECEC), new Color(0x4A2C2C));
    public static final Color MUTED = UIUtil.getContextHelpForeground();

    public static Font monoFont() {
        EditorColorsScheme scheme = EditorColorsManager.getInstance().getGlobalScheme();
        return new Font(scheme.getEditorFontName(), Font.PLAIN, JBFont.label().getSize());
    }

    public static Color codeBackground() {
        Color bg = EditorColorsManager.getInstance().getGlobalScheme().getDefaultBackground();
        return ColorUtil.isDark(UIUtil.getPanelBackground()) ? ColorUtil.darker(bg, 1) : ColorUtil.darker(UIUtil.getPanelBackground(), 1);
    }

    /** Read-only, selectable HTML view that wraps to the available width. */
    public static JEditorPane htmlPane() {
        JEditorPane pane = new JEditorPane();
        HTMLEditorKit kit = new HTMLEditorKitBuilder().withWordWrapViewFactory().build();
        StyleSheet css = kit.getStyleSheet();
        Font f = JBFont.label();
        String mono = monoFont().getFamily();
        String fg = ColorUtil.toHtmlColor(UIUtil.getLabelForeground());
        String code = ColorUtil.toHtmlColor(codeBackground());
        String muted = ColorUtil.toHtmlColor(MUTED);
        String link = ColorUtil.toHtmlColor(JBUI.CurrentTheme.Link.Foreground.ENABLED);
        css.addRule("body { font-family: '" + f.getFamily() + "'; font-size: " + f.getSize() + "pt; color: " + fg + "; margin: 0; }");
        css.addRule("p { margin-top: 0; margin-bottom: 6px; }");
        css.addRule("h2 { font-size: " + (f.getSize() + 5) + "pt; margin: 8px 0 4px 0; }");
        css.addRule("h3 { font-size: " + (f.getSize() + 3) + "pt; margin: 8px 0 4px 0; }");
        css.addRule("h4, h5 { font-size: " + (f.getSize() + 1) + "pt; margin: 6px 0 3px 0; }");
        css.addRule("code { font-family: '" + mono + "'; background-color: " + code + "; }");
        css.addRule(".code { font-family: '" + mono + "'; background-color: " + code + "; padding: 6px; margin: 2px 0 8px 0; }");
        css.addRule(".lang { color: " + muted + "; font-size: " + (f.getSize() - 2) + "pt; margin-bottom: 3px; }");
        css.addRule(".quote { color: " + muted + "; border-left: 3px solid " + muted + "; padding-left: 8px; margin-bottom: 6px; }");
        css.addRule("ul, ol { margin-top: 0; margin-bottom: 6px; margin-left: 18px; }");
        css.addRule("li { margin-bottom: 2px; }");
        css.addRule("li.nested { margin-left: 16px; }");
        css.addRule(".cont { margin-left: 18px; }");
        css.addRule("a { color: " + link + "; }");
        css.addRule("table.md { border-collapse: collapse; margin-bottom: 8px; }");
        css.addRule("table.md th, table.md td { border: 1px solid " + muted + "; padding: 3px 6px; }");
        pane.setEditorKit(kit);
        pane.setEditable(false);
        pane.setOpaque(false);
        pane.setBorder(JBUI.Borders.empty());
        pane.putClientProperty(JEditorPane.HONOR_DISPLAY_PROPERTIES, true);
        pane.addHyperlinkListener(e -> {
            if (e.getEventType() == HyperlinkEvent.EventType.ACTIVATED && e.getURL() != null) BrowserUtil.browse(e.getURL());
        });
        return pane;
    }

    /** Read-only, selectable plain text that wraps. */
    public static JTextArea wrappingText(String text, Font font) {
        JTextArea area = new JTextArea(text);
        area.setLineWrap(true);
        area.setWrapStyleWord(true);
        area.setEditable(false);
        area.setOpaque(false);
        area.setBorder(JBUI.Borders.empty());
        area.setFont(font);
        return area;
    }

    public static String formatDuration(long ms) {
        long s = Math.max(0, ms / 1000);
        if (s < 60) return s + "s";
        long m = s / 60;
        if (m < 60) return m + "m " + (s % 60) + "s";
        return (m / 60) + "h " + (m % 60) + "m";
    }

    public static String formatCost(double usd) {
        if (usd <= 0) return "";
        return usd < 0.01 ? String.format("$%.4f", usd) : String.format("$%.2f", usd);
    }
}
