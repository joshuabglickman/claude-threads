package dev.claudethreads.ui;

import com.intellij.openapi.project.DumbAware;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowFactory;
import com.intellij.ui.components.JBLabel;
import com.intellij.ui.content.Content;
import com.intellij.ui.content.ContentFactory;
import com.intellij.ui.jcef.JBCefApp;
import org.jetbrains.annotations.NotNull;

import javax.swing.*;

public final class ClaudeToolWindowFactory implements ToolWindowFactory, DumbAware {
    @Override
    public void createToolWindowContent(@NotNull Project project, @NotNull ToolWindow toolWindow) {
        Content content;
        if (JBCefApp.isSupported()) {
            WebviewPanel panel = new WebviewPanel(project);
            content = ContentFactory.getInstance().createContent(panel, "", false);
            content.setDisposer(panel);
        } else {
            JBLabel label = new JBLabel("<html><center>Claude Threads needs the embedded browser (JCEF), which isn't "
                    + "available in this IDE.<br>Use a JetBrains Runtime with JCEF, or turn it on with the "
                    + "<code>ide.browser.jcef.enabled</code> registry key.</center></html>", SwingConstants.CENTER);
            content = ContentFactory.getInstance().createContent(label, "", false);
        }
        toolWindow.getContentManager().addContent(content);
    }
}
