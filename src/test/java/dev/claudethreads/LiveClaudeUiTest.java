package dev.claudethreads;

import com.intellij.testFramework.PlatformTestUtil;
import com.intellij.testFramework.fixtures.BasePlatformTestCase;
import com.intellij.util.ui.UIUtil;
import dev.claudethreads.model.ChatThread;
import dev.claudethreads.model.Segment;
import dev.claudethreads.model.Turn;
import dev.claudethreads.ui.ClaudeMainPanel;

import javax.imageio.ImageIO;
import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.File;

/** End-to-end: runs real `claude` processes through the plugin and renders the tool window to PNGs. */
public class LiveClaudeUiTest extends BasePlatformTestCase {

    public void testParallelThreadsCancelAndEdit() throws Exception {
        ThreadManager mgr = ThreadManager.getInstance(getProject());
        ClaudeMainPanel panel = new ClaudeMainPanel(getProject());
        try {
            ChatThread a = mgr.newThread();
            a.model = "haiku";
            ChatThread b = mgr.newThread();
            b.model = "haiku";
            ChatThread c = mgr.newThread();
            c.model = "haiku";

            mgr.send(a, "Remember: the secret word is PLUM. Reply with a short markdown list of 3 fruits, then the word OK.");
            mgr.send(b, "Use the Bash tool to run `echo hello-from-tool`, then summarize the output in one sentence.");
            mgr.send(c, "Write a 600-word story about a lighthouse.");

            pump(() -> a.isRunning() || b.isRunning(), 120_000, () -> {});
            // c should still be running: cancel it.
            assertTrue("thread c should still be running", c.isRunning());
            snapshot(panel, "1-parallel-running");
            mgr.cancel(c);
            pump(() -> false, 1500, () -> {});
            assertEquals(Turn.Status.CANCELLED, c.lastTurn().status);
            assertFalse(c.isRunning());

            assertEquals(dump(a), Turn.Status.DONE, a.lastTurn().status);
            assertEquals(dump(b), Turn.Status.DONE, b.lastTurn().status);
            assertTrue(dump(b), b.lastTurn().segments.stream().anyMatch(s -> s.kind == Segment.Kind.TOOL
                    && s.toolResult != null && s.toolResult.contains("hello-from-tool")));

            // Second turn on A, then edit it: the edited turn must not see the original second turn.
            mgr.send(a, "Forget that. The secret word is now KIWI. Reply OK.");
            pump(a::isRunning, 120_000, () -> {});
            mgr.editAndResend(a, 1, "What is the secret word? Answer with just the word.");
            assertEquals(2, a.turns.size());
            pump(a::isRunning, 120_000, () -> {});
            String answer = lastText(a);
            assertTrue("expected PLUM after edit, got: " + answer, answer.toUpperCase().contains("PLUM"));

            panel.setSize(1100, 900);
            selectAndSnapshot(panel, a, "2-thread-a-after-edit");
            selectAndSnapshot(panel, b, "3-thread-b-tool");
            selectAndSnapshot(panel, c, "4-thread-c-cancelled");
        } finally {
            mgr.cancelAll();
            panel.dispose();
        }
    }

    private static String lastText(ChatThread t) {
        StringBuilder sb = new StringBuilder();
        for (Segment s : t.lastTurn().segments) if (s.kind == Segment.Kind.TEXT) sb.append(s.text);
        return sb.toString();
    }

    private static String dump(ChatThread t) {
        StringBuilder sb = new StringBuilder(t.title).append('\n');
        for (Turn turn : t.turns) {
            sb.append("> ").append(turn.userText).append(" [").append(turn.status).append("]\n");
            for (Segment s : turn.segments) sb.append("  ").append(s.kind).append(": ").append(s.toolName == null ? "" : s.toolName + " ")
                    .append(s.text).append(s.toolResult == null ? "" : " => " + s.toolResult).append('\n');
        }
        return sb.toString();
    }

    private void selectAndSnapshot(ClaudeMainPanel panel, ChatThread t, String name) throws Exception {
        panel.selectForTest(t);
        pump(() -> false, 600, () -> {});
        snapshot(panel, name);
    }

    private static void pump(java.util.function.BooleanSupplier whileTrue, long timeoutMs, Runnable each) {
        long end = System.currentTimeMillis() + timeoutMs;
        do {
            PlatformTestUtil.dispatchAllEventsInIdeEventQueue();
            each.run();
            try { Thread.sleep(50); } catch (InterruptedException ignored) {}
            PlatformTestUtil.dispatchAllEventsInIdeEventQueue();
        } while (whileTrue.getAsBoolean() && System.currentTimeMillis() < end);
    }

    private static void snapshot(Component panel, String name) throws Exception {
        if (panel.getWidth() == 0) panel.setSize(1100, 900);
        for (int i = 0; i < 3; i++) {
            UIUtil.layoutRecursively(panel);
            PlatformTestUtil.dispatchAllEventsInIdeEventQueue();
        }
        BufferedImage img = new BufferedImage(panel.getWidth(), panel.getHeight(), BufferedImage.TYPE_INT_RGB);
        // Note: headless components have no native peer, so Swing never validates list cell renderers and the thread
        // list's rows paint empty here. They render normally in a real IDE.
        Graphics2D g = img.createGraphics();
        g.setColor(UIUtil.getPanelBackground());
        g.fillRect(0, 0, img.getWidth(), img.getHeight());
        panel.paint(g);
        g.dispose();
        File dir = new File(System.getProperty("claudeThreads.screenshotDir", "build/screenshots"));
        dir.mkdirs();
        ImageIO.write(img, "png", new File(dir, name + ".png"));
    }
}
