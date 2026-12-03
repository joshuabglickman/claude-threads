package dev.claudethreads.ui;

import com.intellij.openapi.Disposable;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.util.Disposer;
import com.intellij.ui.OnePixelSplitter;
import dev.claudethreads.ThreadManager;
import dev.claudethreads.model.ChatThread;

import javax.swing.*;
import java.awt.*;

/** Tool window content: thread list on the left, selected conversation on the right. */
public final class ClaudeMainPanel extends JPanel implements Disposable {
    private final ThreadManager manager;
    private final ThreadListPanel threadList;
    private final ConversationPanel conversation;
    private final Timer refresher;
    private volatile boolean listDirty = true;

    public ClaudeMainPanel(Project project) {
        super(new BorderLayout());
        manager = ThreadManager.getInstance(project);
        conversation = new ConversationPanel(project, this::createThread);
        Disposer.register(this, conversation);
        threadList = new ThreadListPanel(project, t -> {
            if (t != conversation.thread()) conversation.setThread(t);
        }, () -> {
            ChatThread t = createThread();
            conversation.setThread(t);
            conversation.focusInput();
        });

        OnePixelSplitter splitter = new OnePixelSplitter(false, "ClaudeThreads.splitter", 0.25f);
        splitter.setFirstComponent(threadList);
        splitter.setSecondComponent(conversation);
        add(splitter, BorderLayout.CENTER);

        manager.addListener(() -> listDirty = true, this);
        manager.setInputSink(text -> conversation.insertText(text));
        Disposer.register(this, () -> manager.setInputSink(null));

        refresher = new Timer(150, e -> {
            if (listDirty || manager.runningCount() > 0) {
                listDirty = false;
                threadList.refresh();
                if (threadList.selected() == null && conversation.thread() != null
                        && manager.threads().contains(conversation.thread())) {
                    threadList.select(conversation.thread());
                } else if (conversation.thread() != null && !manager.threads().contains(conversation.thread())) {
                    conversation.setThread(threadList.selected());
                }
            }
        });
        refresher.start();

        if (!manager.threads().isEmpty()) {
            ChatThread first = manager.threads().get(0);
            threadList.select(first);
            conversation.setThread(first);
        }
    }

    private ChatThread createThread() {
        ChatThread t = manager.newThread();
        threadList.refresh();
        threadList.select(t);
        return t;
    }

    /** Selects a thread as if the user clicked it in the list. */
    public void selectForTest(ChatThread t) {
        threadList.refresh();
        threadList.select(t);
        conversation.setThread(t);
    }

    @Override
    public void dispose() {
        refresher.stop();
    }
}
