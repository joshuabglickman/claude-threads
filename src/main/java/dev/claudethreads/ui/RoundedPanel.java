package dev.claudethreads.ui;

import com.intellij.util.ui.JBUI;

import javax.swing.*;
import java.awt.*;

/** A panel with a rounded, optionally filled and outlined, background. */
public class RoundedPanel extends JPanel {
    private final Color fill;
    private final Color outline;

    public RoundedPanel(LayoutManager layout, Color fill, Color outline) {
        super(layout);
        this.fill = fill;
        this.outline = outline;
        setOpaque(false);
    }

    @Override
    protected void paintComponent(Graphics g) {
        Graphics2D g2 = (Graphics2D) g.create();
        try {
            g2.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
            int arc = JBUI.scale(10);
            if (fill != null) {
                g2.setColor(fill);
                g2.fillRoundRect(0, 0, getWidth() - 1, getHeight() - 1, arc, arc);
            }
            if (outline != null) {
                g2.setColor(outline);
                g2.drawRoundRect(0, 0, getWidth() - 1, getHeight() - 1, arc, arc);
            }
        } finally {
            g2.dispose();
        }
        super.paintComponent(g);
    }
}
