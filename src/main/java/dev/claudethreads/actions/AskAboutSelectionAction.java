package dev.claudethreads.actions;

import com.intellij.openapi.actionSystem.ActionUpdateThread;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.actionSystem.CommonDataKeys;
import com.intellij.openapi.editor.Document;
import com.intellij.openapi.editor.Editor;
import com.intellij.openapi.editor.SelectionModel;
import com.intellij.openapi.fileEditor.FileDocumentManager;
import com.intellij.openapi.project.DumbAwareAction;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.util.io.FileUtil;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowManager;
import dev.claudethreads.ThreadManager;
import org.jetbrains.annotations.NotNull;

/** Editor popup action: drops a reference to the selected code into the Claude message box. */
public final class AskAboutSelectionAction extends DumbAwareAction {
    @Override
    public void actionPerformed(@NotNull AnActionEvent e) {
        Project project = e.getProject();
        Editor editor = e.getData(CommonDataKeys.EDITOR);
        if (project == null || editor == null) return;
        Document doc = editor.getDocument();
        VirtualFile file = FileDocumentManager.getInstance().getFile(doc);
        SelectionModel sel = editor.getSelectionModel();
        String path = file == null ? "untitled" : relativePath(project, file);
        String ref;
        if (sel.hasSelection()) {
            int startLine = doc.getLineNumber(sel.getSelectionStart()) + 1;
            int endLine = doc.getLineNumber(Math.max(sel.getSelectionStart(), sel.getSelectionEnd() - 1)) + 1;
            ref = "In `" + path + "` (lines " + startLine + "-" + endLine + "):\n```\n" + sel.getSelectedText() + "\n```\n";
        } else {
            ref = "In `" + path + "`: ";
        }
        ToolWindow tw = ToolWindowManager.getInstance(project).getToolWindow("Claude Threads");
        if (tw == null) return;
        tw.activate(() -> ThreadManager.getInstance(project).insertIntoInput(ref), true, true);
    }

    private static String relativePath(Project project, VirtualFile file) {
        String base = project.getBasePath();
        if (base != null) {
            String rel = FileUtil.getRelativePath(base, file.getPath(), '/');
            if (rel != null && !rel.startsWith("..")) return rel;
        }
        return file.getPath();
    }

    @Override
    public void update(@NotNull AnActionEvent e) {
        e.getPresentation().setEnabledAndVisible(e.getProject() != null && e.getData(CommonDataKeys.EDITOR) != null);
    }

    @Override
    public @NotNull ActionUpdateThread getActionUpdateThread() {
        return ActionUpdateThread.BGT;
    }
}
