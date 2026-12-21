package dev.claudethreads.settings;

import com.intellij.openapi.fileChooser.FileChooserDescriptorFactory;
import com.intellij.openapi.options.Configurable;
import com.intellij.openapi.ui.ComboBox;
import com.intellij.openapi.ui.TextFieldWithBrowseButton;
import com.intellij.ui.components.JBCheckBox;
import com.intellij.ui.components.JBTextField;
import com.intellij.util.ui.FormBuilder;
import com.intellij.util.ui.JBFont;
import org.jetbrains.annotations.Nls;

import javax.swing.*;
import java.awt.BorderLayout;
import java.awt.GraphicsEnvironment;
import java.util.Objects;
import java.util.stream.IntStream;
import java.util.stream.Stream;

public final class ClaudeSettingsConfigurable implements Configurable {
    public static final String[] PERMISSION_MODES = {"default", "acceptEdits", "plan", "bypassPermissions"};
    public static final String[] MODELS = {"", "opus", "sonnet", "haiku"};

    private static final String AUTO_ZOOM = "Automatic";
    /** Same steps as ZOOM_STEPS in webview/src/zoom.ts. */
    private static final String[] ZOOMS = {AUTO_ZOOM, "70%", "80%", "90%", "100%", "110%", "125%", "150%", "175%", "200%", "250%", "300%"};

    /** First entry of the font and size lists, naming what the IDE currently uses. Set in createComponent. */
    private String ideFont;
    private String ideFontSize;
    private JButton resetFont;

    private TextFieldWithBrowseButton cliPath;
    private ComboBox<String> model;
    private ComboBox<String> permissionMode;
    private ComboBox<String> fontFamily;
    private ComboBox<String> fontSize;
    private ComboBox<String> zoom;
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
        ideFont = "IntelliJ default (" + JBFont.label().getFamily() + ")";
        ideFontSize = "IntelliJ default (" + JBFont.label().getSize() + ")";
        fontFamily = new ComboBox<>(Stream.concat(Stream.of(ideFont),
                Stream.of(GraphicsEnvironment.getLocalGraphicsEnvironment().getAvailableFontFamilyNames())).toArray(String[]::new));
        fontSize = new ComboBox<>(Stream.concat(Stream.of(ideFontSize),
                IntStream.of(10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32, 36).mapToObj(String::valueOf)).toArray(String[]::new));
        resetFont = new JButton("Reset to IntelliJ's Font");
        resetFont.addActionListener(e -> {
            fontFamily.setSelectedItem(ideFont);
            fontSize.setSelectedItem(ideFontSize);
        });
        fontFamily.addActionListener(e -> updateResetFont());
        fontSize.addActionListener(e -> updateResetFont());
        JPanel resetRow = new JPanel(new BorderLayout());
        resetRow.add(resetFont, BorderLayout.WEST);
        zoom = new ComboBox<>(ZOOMS);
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
                .addLabeledComponent("Font:", fontFamily)
                .addLabeledComponent("Font size:", fontSize)
                .addComponentToRightColumn(resetRow)
                .addLabeledComponent("Zoom:", zoom)
                .addLabeledComponent("Extra CLI arguments:", extraArgs)
                .addComponent(refreshFiles)
                .addComponentFillVertically(new JPanel(), 0)
                .getPanel();
    }

    /** There is something to reset only while a font or size is overridden. */
    private void updateResetFont() {
        resetFont.setEnabled(!selectedFont().isEmpty() || selectedFontSize() != 0);
    }

    private String selectedFont() {
        String s = (String) fontFamily.getSelectedItem();
        return s == null || s.equals(ideFont) ? "" : s;
    }

    private int selectedFontSize() {
        String s = (String) fontSize.getSelectedItem();
        return s == null || s.equals(ideFontSize) ? 0 : Integer.parseInt(s);
    }

    private int selectedZoom() {
        String s = (String) zoom.getSelectedItem();
        return s == null || s.equals(AUTO_ZOOM) ? 0 : Integer.parseInt(s.replace("%", ""));
    }

    @Override
    public boolean isModified() {
        ClaudeSettings.Data d = ClaudeSettings.getInstance().data();
        return !Objects.equals(cliPath.getText(), d.cliPath)
                || !Objects.equals(model.getEditor().getItem(), d.defaultModel)
                || !Objects.equals(permissionMode.getSelectedItem(), d.defaultPermissionMode)
                || !selectedFont().equals(d.fontFamily)
                || selectedFontSize() != d.fontSize
                || selectedZoom() != d.zoom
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
        d.fontFamily = selectedFont();
        d.fontSize = selectedFontSize();
        d.zoom = selectedZoom();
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
        fontFamily.setSelectedItem(d.fontFamily.isEmpty() ? ideFont : d.fontFamily);
        fontSize.setSelectedItem(d.fontSize == 0 ? ideFontSize : String.valueOf(d.fontSize));
        updateResetFont();
        zoom.setSelectedItem(d.zoom == 0 ? AUTO_ZOOM : d.zoom + "%");
        extraArgs.setText(d.extraArgs);
        refreshFiles.setSelected(d.refreshFilesAfterTurn);
    }
}
