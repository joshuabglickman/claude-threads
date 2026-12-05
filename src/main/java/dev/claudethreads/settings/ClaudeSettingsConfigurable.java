package dev.claudethreads.settings;

import com.intellij.openapi.fileChooser.FileChooserDescriptorFactory;
import com.intellij.openapi.options.Configurable;
import com.intellij.openapi.ui.ComboBox;
import com.intellij.openapi.ui.TextFieldWithBrowseButton;
import com.intellij.ui.components.JBCheckBox;
import com.intellij.ui.components.JBTextField;
import com.intellij.util.ui.FormBuilder;
import org.jetbrains.annotations.Nls;

import javax.swing.*;
import java.util.Objects;

public final class ClaudeSettingsConfigurable implements Configurable {
    public static final String[] PERMISSION_MODES = {"default", "acceptEdits", "plan", "bypassPermissions"};
    public static final String[] MODELS = {"", "opus", "sonnet", "haiku"};

    private TextFieldWithBrowseButton cliPath;
    private ComboBox<String> model;
    private ComboBox<String> permissionMode;
    private JBTextField extraArgs;
    private JBCheckBox refreshFiles;

    @Override
    public @Nls String getDisplayName() {
        return "Claude Threads";
    }

    @Override
    public JComponent createComponent() {
        cliPath = new TextFieldWithBrowseButton();
        // Opens the chooser directly: addBrowseFolderListener's 242-compatible overload is scheduled for removal.
        cliPath.addActionListener(e -> {
            var descriptor = FileChooserDescriptorFactory.createSingleFileNoJarsDescriptor()
                    .withTitle("Claude CLI").withDescription("Path to the claude executable");
            var current = com.intellij.openapi.vfs.LocalFileSystem.getInstance().findFileByPath(cliPath.getText().trim());
            var chosen = com.intellij.openapi.fileChooser.FileChooser.chooseFile(descriptor, cliPath, null, current);
            if (chosen != null) cliPath.setText(com.intellij.openapi.util.io.FileUtil.toSystemDependentName(chosen.getPath()));
        });
        model = new ComboBox<>(MODELS);
        model.setEditable(true);
        permissionMode = new ComboBox<>(PERMISSION_MODES);
        extraArgs = new JBTextField();
        refreshFiles = new JBCheckBox("Refresh project files after each response");
        JLabel hint = new JLabel("<html><small>Leave the CLI path empty to auto-detect (currently: "
                + ClaudeSettings.getInstance().resolveCliPath() + ").<br>"
                + "Leave the model empty to use your Claude Code default.</small></html>");
        return FormBuilder.createFormBuilder()
                .addLabeledComponent("Claude CLI path:", cliPath)
                .addComponentToRightColumn(hint)
                .addLabeledComponent("Default model:", model)
                .addLabeledComponent("Default permission mode:", permissionMode)
                .addLabeledComponent("Extra CLI arguments:", extraArgs)
                .addComponent(refreshFiles)
                .addComponentFillVertically(new JPanel(), 0)
                .getPanel();
    }

    @Override
    public boolean isModified() {
        ClaudeSettings.Data d = ClaudeSettings.getInstance().data();
        return !Objects.equals(cliPath.getText(), d.cliPath)
                || !Objects.equals(model.getEditor().getItem(), d.defaultModel)
                || !Objects.equals(permissionMode.getSelectedItem(), d.defaultPermissionMode)
                || !Objects.equals(extraArgs.getText(), d.extraArgs)
                || refreshFiles.isSelected() != d.refreshFilesAfterTurn;
    }

    @Override
    public void apply() {
        ClaudeSettings.Data d = ClaudeSettings.getInstance().data();
        d.cliPath = cliPath.getText().trim();
        Object m = model.getEditor().getItem();
        d.defaultModel = m == null ? "" : m.toString().trim();
        d.defaultPermissionMode = (String) permissionMode.getSelectedItem();
        d.extraArgs = extraArgs.getText().trim();
        d.refreshFilesAfterTurn = refreshFiles.isSelected();
        ClaudeSettings.getInstance().fireChanged();
    }

    @Override
    public void reset() {
        ClaudeSettings.Data d = ClaudeSettings.getInstance().data();
        cliPath.setText(d.cliPath);
        model.setSelectedItem(d.defaultModel);
        permissionMode.setSelectedItem(d.defaultPermissionMode);
        extraArgs.setText(d.extraArgs);
        refreshFiles.setSelected(d.refreshFilesAfterTurn);
    }
}
