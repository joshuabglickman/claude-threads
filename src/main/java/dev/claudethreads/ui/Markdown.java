package dev.claudethreads.ui;

import com.intellij.openapi.util.text.StringUtil;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Small Markdown → HTML converter good enough for chat responses (and safe to run on half-streamed text). */
public final class Markdown {
    private static final Pattern HEADING = Pattern.compile("^(#{1,6})\\s+(.*)$");
    private static final Pattern BULLET = Pattern.compile("^(\\s*)[-*+]\\s+(.*)$");
    private static final Pattern NUMBERED = Pattern.compile("^(\\s*)\\d+[.)]\\s+(.*)$");
    private static final Pattern TABLE_SEP = Pattern.compile("^\\s*\\|?\\s*:?-{2,}.*$");

    private Markdown() {}

    public static String toHtml(String md) {
        StringBuilder out = new StringBuilder();
        String[] lines = md.replace("\r\n", "\n").split("\n", -1);
        StringBuilder para = new StringBuilder();
        String listTag = null;
        for (int i = 0; i < lines.length; i++) {
            String line = lines[i];
            String trimmed = line.trim();

            if (trimmed.startsWith("```")) {
                flushPara(out, para);
                listTag = closeList(out, listTag);
                String lang = trimmed.substring(3).trim();
                StringBuilder code = new StringBuilder();
                int j = i + 1;
                while (j < lines.length && !lines[j].trim().startsWith("```")) {
                    if (code.length() > 0) code.append("<br>");
                    code.append(codeLine(lines[j]));
                    j++;
                }
                out.append("<div class='code'>");
                if (!lang.isEmpty()) out.append("<div class='lang'>").append(esc(lang)).append("</div>");
                out.append(code.length() == 0 ? "&nbsp;" : code).append("</div>");
                i = j;
                continue;
            }
            if (trimmed.isEmpty()) {
                flushPara(out, para);
                listTag = closeList(out, listTag);
                continue;
            }
            // Tables: header row followed by a |---| separator.
            if (trimmed.contains("|") && i + 1 < lines.length && TABLE_SEP.matcher(lines[i + 1]).matches()
                    && lines[i + 1].contains("-")) {
                flushPara(out, para);
                listTag = closeList(out, listTag);
                out.append("<table class='md'><tr>");
                for (String cell : cells(trimmed)) out.append("<th>").append(inline(cell)).append("</th>");
                out.append("</tr>");
                int j = i + 2;
                while (j < lines.length && lines[j].contains("|") && !lines[j].isBlank()) {
                    out.append("<tr>");
                    for (String cell : cells(lines[j].trim())) out.append("<td>").append(inline(cell)).append("</td>");
                    out.append("</tr>");
                    j++;
                }
                out.append("</table>");
                i = j - 1;
                continue;
            }
            Matcher m;
            if ((m = HEADING.matcher(trimmed)).matches()) {
                flushPara(out, para);
                listTag = closeList(out, listTag);
                int level = Math.min(m.group(1).length() + 1, 5);
                out.append("<h").append(level).append(">").append(inline(m.group(2))).append("</h").append(level).append(">");
                continue;
            }
            if (trimmed.matches("^(-{3,}|\\*{3,}|_{3,})$")) {
                flushPara(out, para);
                listTag = closeList(out, listTag);
                out.append("<hr>");
                continue;
            }
            if (trimmed.startsWith(">")) {
                flushPara(out, para);
                listTag = closeList(out, listTag);
                out.append("<div class='quote'>").append(inline(trimmed.substring(1).trim())).append("</div>");
                continue;
            }
            boolean bullet = (m = BULLET.matcher(line)).matches();
            if (!bullet) m = NUMBERED.matcher(line);
            if (bullet || m.matches()) {
                flushPara(out, para);
                String tag = bullet ? "ul" : "ol";
                if (!tag.equals(listTag)) {
                    closeList(out, listTag);
                    out.append("<").append(tag).append(">");
                    listTag = tag;
                }
                String indent = m.group(1).length() >= 2 ? " class='nested'" : "";
                out.append("<li").append(indent).append(">").append(inline(m.group(2))).append("</li>");
                continue;
            }
            if (listTag != null && line.startsWith("  ")) { // continuation of a list item
                out.append("<div class='cont'>").append(inline(trimmed)).append("</div>");
                continue;
            }
            listTag = closeList(out, listTag);
            if (para.length() > 0) para.append("<br>");
            para.append(inline(trimmed));
        }
        flushPara(out, para);
        closeList(out, listTag);
        return out.toString();
    }

    private static String[] cells(String row) {
        String r = row;
        if (r.startsWith("|")) r = r.substring(1);
        if (r.endsWith("|")) r = r.substring(0, r.length() - 1);
        String[] parts = r.split("\\|", -1);
        for (int k = 0; k < parts.length; k++) parts[k] = parts[k].trim();
        return parts;
    }

    private static void flushPara(StringBuilder out, StringBuilder para) {
        if (para.length() > 0) {
            out.append("<p>").append(para).append("</p>");
            para.setLength(0);
        }
    }

    private static String closeList(StringBuilder out, String listTag) {
        if (listTag != null) out.append("</").append(listTag).append(">");
        return null;
    }

    /** Keeps indentation but lets long lines wrap (Swing's HTML renderer can't wrap {@code <pre>}). */
    private static String codeLine(String line) {
        String expanded = line.replace("\t", "    ");
        int lead = 0;
        while (lead < expanded.length() && expanded.charAt(lead) == ' ') lead++;
        String rest = esc(expanded.substring(lead)).replace("  ", " &nbsp;");
        return "&nbsp;".repeat(lead) + (rest.isEmpty() ? "&nbsp;" : rest);
    }

    private static final Pattern INLINE_CODE = Pattern.compile("`([^`]+)`");
    private static final Pattern BOLD = Pattern.compile("\\*\\*(.+?)\\*\\*|__(.+?)__");
    private static final Pattern ITALIC = Pattern.compile("(?<![*\\w])\\*(?!\\s)(.+?)(?<!\\s)\\*(?![*\\w])|(?<![_\\w])_(?!\\s)(.+?)(?<!\\s)_(?![_\\w])");
    private static final Pattern STRIKE = Pattern.compile("~~(.+?)~~");
    private static final Pattern LINK = Pattern.compile("\\[([^\\]]+)]\\(([^)\\s]+)\\)");

    static String inline(String text) {
        // Pull code spans out first so their content isn't formatted.
        java.util.List<String> codes = new java.util.ArrayList<>();
        Matcher cm = INLINE_CODE.matcher(text);
        StringBuilder sb = new StringBuilder();
        while (cm.find()) {
            codes.add(cm.group(1));
            cm.appendReplacement(sb, Matcher.quoteReplacement("\u0000" + (codes.size() - 1) + "\u0000"));
        }
        cm.appendTail(sb);
        String s = esc(sb.toString());
        s = LINK.matcher(s).replaceAll("<a href=\"$2\">$1</a>");
        s = BOLD.matcher(s).replaceAll(mr -> "<b>" + Matcher.quoteReplacement(mr.group(1) != null ? mr.group(1) : mr.group(2)) + "</b>");
        s = ITALIC.matcher(s).replaceAll(mr -> "<i>" + Matcher.quoteReplacement(mr.group(1) != null ? mr.group(1) : mr.group(2)) + "</i>");
        s = STRIKE.matcher(s).replaceAll("<strike>$1</strike>");
        for (int k = 0; k < codes.size(); k++) {
            s = s.replace("\u0000" + k + "\u0000", "<code>" + esc(codes.get(k)) + "</code>");
        }
        return s;
    }

    static String esc(String s) {
        return StringUtil.escapeXmlEntities(s);
    }
}
