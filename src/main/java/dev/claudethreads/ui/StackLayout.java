package dev.claudethreads.ui;

import java.awt.*;

/**
 * Vertical layout that gives every child the full width and asks for its height <em>at that width</em>, so wrapping
 * text components (JTextArea, JEditorPane) report the right height. Nest it instead of BorderLayout around wrapping text.
 */
public final class StackLayout implements LayoutManager {
    private final int gap;

    public StackLayout(int gap) {
        this.gap = gap;
    }

    @Override public void addLayoutComponent(String name, Component comp) {}
    @Override public void removeLayoutComponent(Component comp) {}

    private static int innerWidth(Container parent) {
        Insets in = parent.getInsets();
        int w = parent.getWidth();
        if (w <= 0) w = 400;
        return Math.max(1, w - in.left - in.right);
    }

    private static int heightAt(Component c, int width) {
        if (c.getWidth() != width) c.setSize(width, Math.max(c.getHeight(), 10));
        return c.getPreferredSize().height;
    }

    @Override
    public Dimension preferredLayoutSize(Container parent) {
        Insets in = parent.getInsets();
        int w = innerWidth(parent);
        int h = 0;
        int n = 0;
        for (Component c : parent.getComponents()) {
            if (!c.isVisible()) continue;
            if (n++ > 0) h += gap;
            h += heightAt(c, w);
        }
        return new Dimension(w + in.left + in.right, h + in.top + in.bottom);
    }

    @Override
    public Dimension minimumLayoutSize(Container parent) {
        Insets in = parent.getInsets();
        return new Dimension(in.left + in.right + 50, preferredLayoutSize(parent).height);
    }

    @Override
    public void layoutContainer(Container parent) {
        Insets in = parent.getInsets();
        int w = innerWidth(parent);
        int y = in.top;
        for (Component c : parent.getComponents()) {
            if (!c.isVisible()) continue;
            int h = heightAt(c, w);
            c.setBounds(in.left, y, w, h);
            y += h + gap;
        }
    }
}
