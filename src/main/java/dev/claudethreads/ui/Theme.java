package dev.claudethreads.ui;

import com.intellij.openapi.editor.colors.EditorColorsManager;
import com.intellij.ui.ColorUtil;
import com.intellij.ui.JBColor;
import com.intellij.util.ui.JBFont;
import com.intellij.util.ui.JBUI;
import com.intellij.util.ui.UIUtil;

import java.awt.*;
import java.util.LinkedHashMap;
import java.util.Map;

/** The current IDE theme as the --ct-* CSS variables the shared web UI is styled with (see webview/src/styles.css). */
final class Theme {
    private Theme() {}

    static Map<String, String> cssVariables() {
        Map<String, String> v = new LinkedHashMap<>();
        Font font = JBFont.label();
        String mono = EditorColorsManager.getInstance().getGlobalScheme().getEditorFontName();
        Color bg = UIUtil.getPanelBackground();
        boolean dark = ColorUtil.isDark(bg);
        Color fg = UIUtil.getLabelForeground();
        Color accent = JBColor.namedColor("Button.default.startBackground", JBUI.CurrentTheme.Link.Foreground.ENABLED);

        v.put("--ct-font", "'" + font.getFamily() + "', system-ui, sans-serif");
        v.put("--ct-font-size", font.getSize() + "px");
        v.put("--ct-mono", "'" + mono + "', 'JetBrains Mono', Consolas, monospace");
        v.put("--ct-fg", hex(fg));
        v.put("--ct-bg", hex(bg));
        v.put("--ct-muted", hex(UIUtil.getContextHelpForeground()));
        v.put("--ct-border", hex(JBColor.border()));
        v.put("--ct-user-bg", hex(JBColor.namedColor("Claude.userMessageBackground",
                new JBColor(new Color(0xEEF3FB), new Color(0x2E3440)))));
        v.put("--ct-error-bg", hex(dark ? new Color(0x4A2C2C) : new Color(0xFDECEC)));
        v.put("--ct-error-fg", hex(JBColor.namedColor("Label.errorForeground", new JBColor(new Color(0xC7222D), new Color(0xFF5261)))));
        v.put("--ct-ok", hex(dark ? new Color(0x5FB865) : new Color(0x369650)));
        v.put("--ct-warn", hex(dark ? new Color(0xD6A03A) : new Color(0xB07A10)));
        v.put("--ct-code-bg", hex(dark ? ColorUtil.darker(EditorColorsManager.getInstance().getGlobalScheme().getDefaultBackground(), 1)
                : ColorUtil.darker(bg, 1)));
        v.put("--ct-link", hex(JBUI.CurrentTheme.Link.Foreground.ENABLED));
        v.put("--ct-sel-bg", hex(UIUtil.getListSelectionBackground(true)));
        v.put("--ct-sel-fg", hex(UIUtil.getListSelectionForeground(true)));
        v.put("--ct-hover-bg", hex(JBUI.CurrentTheme.List.Hover.background(true)));
        v.put("--ct-input-bg", hex(UIUtil.getTextFieldBackground()));
        v.put("--ct-input-fg", hex(UIUtil.getTextFieldForeground()));
        v.put("--ct-input-border", hex(JBColor.namedColor("Component.borderColor", JBColor.border())));
        v.put("--ct-focus", hex(JBUI.CurrentTheme.Focus.focusColor()));
        v.put("--ct-btn-bg", hex(accent));
        v.put("--ct-btn-fg", hex(JBColor.namedColor("Button.default.foreground", Color.WHITE)));
        v.put("--ct-btn-hover", hex(ColorUtil.darker(accent, 1)));
        v.put("--ct-btn2-bg", hex(JBColor.namedColor("Button.startBackground", bg)));
        v.put("--ct-btn2-fg", hex(JBColor.namedColor("Button.foreground", fg)));
        v.put("--ct-btn2-hover", hex(dark ? ColorUtil.brighter(JBColor.namedColor("Button.startBackground", bg), 1)
                : ColorUtil.darker(JBColor.namedColor("Button.startBackground", bg), 1)));
        v.put("--ct-badge-bg", hex(accent));
        v.put("--ct-badge-fg", "#ffffff");
        return v;
    }

    private static String hex(Color c) {
        return "#" + ColorUtil.toHex(c);
    }
}
