package com.faro.mobile;

import java.net.URI;
import java.net.URL;
import java.util.Locale;

/** What FaroFilesPlugin takes from the page, checked: a name to save under, a web address, a type. Plain Java, tested. */
final class KeptFiles {
    /** The longest name saved under, in characters: a longer one is cut before its extension, which stays. */
    static final int LONGEST = 120;
    /** Past this, what follows the last dot is part of the name rather than its extension. */
    private static final int LONGEST_EXTENSION = 16;

    private KeptFiles() {}

    /** The file's name as a name to save under: its last part, without what a path is made of, never empty. */
    static String name(String raw) {
        String last = "";
        for (String part : (raw == null ? "" : raw).split("/")) {
            if (!part.isEmpty()) last = part;
        }
        String clean = trim(last.replace(':', '-'));
        if (clean.isEmpty()) return "archivo";
        if (clean.codePointCount(0, clean.length()) <= LONGEST) return clean;
        // Cut before the extension, so the file still opens with what opens its kind.
        int dot = clean.lastIndexOf('.');
        String extension = dot > 0 ? clean.substring(dot) : "";
        int kept = extension.codePointCount(0, extension.length());
        if (kept > LONGEST_EXTENSION || extension.indexOf(' ') >= 0) {
            extension = "";
            kept = 0;
        }
        String base = extension.isEmpty() ? clean : clean.substring(0, dot);
        String cut = trim(base.substring(0, base.offsetByCodePoints(0, LONGEST - kept)));
        return (cut.isEmpty() ? "archivo" : cut) + extension;
    }

    /** Only a web address (http or https, with a host) is fetched. */
    static URL address(String raw) {
        if (raw == null) return null;
        try {
            URI uri = new URI(raw);
            String scheme = uri.getScheme();
            if (!("http".equals(scheme) || "https".equals(scheme)) || uri.getHost() == null) return null;
            return uri.toURL();
        } catch (Exception e) {
            return null;
        }
    }

    /** A type the page gave, when it is one (type/subtype, its parameters left out). */
    static String type(String raw) {
        if (raw == null) return null;
        String type = raw.trim().toLowerCase(Locale.ROOT);
        int semicolon = type.indexOf(';');
        if (semicolon >= 0) type = type.substring(0, semicolon).trim();
        return type.matches("[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*") ? type : null;
    }

    /** How much later than its note a place may have been written by the run that wrote it (its last bytes, the disk). */
    static final long WRITE_SLACK_MS = 10_000;
    /** How much earlier than the «save as» was asked for a place it made may say it was written (clocks, coarse times). */
    static final long MADE_SLACK_MS = 60_000;

    /** A place written down until it is filled (FaroFilesPlugin). */
    static final class Note {
        final boolean made;
        final boolean opened;
        final String run;
        final long written;
        final String place;

        private Note(boolean made, boolean opened, String run, long written, String place) {
            this.made = made;
            this.opened = opened;
            this.run = run;
            this.written = written;
            this.place = place;
        }

        /** Whether it held no whole file when its run ended: made by the «save as», or cut open to be written. */
        boolean unfinished() {
            return made || opened;
        }
    }

    /**
     * How a place picked is written down until it is filled: made just now by the «save as» or a file the person chose
     * to replace, whether it has been cut open to be written, then a line each for the run of the app that picked it,
     * when it was last written to (ms since 1970), and the place.
     */
    static String note(boolean made, boolean opened, String run, long written, String place) {
        return (made ? "m" : "r") + (opened ? "w" : "-") + run + "\n" + written + "\n" + place;
    }

    /** A note read back, or null when it is not one. */
    static Note read(String note) {
        if (note == null || note.length() < 3 || "mr".indexOf(note.charAt(0)) < 0 || "w-".indexOf(note.charAt(1)) < 0) return null;
        String[] parts = note.substring(2).split("\n", 3);
        if (parts.length != 3 || parts[0].isEmpty() || parts[2].isEmpty()) return null;
        try {
            return new Note(note.charAt(0) == 'm', note.charAt(1) == 'w', parts[0], Long.parseLong(parts[1]), parts[2]);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /**
     * Whether a place an earlier run left unfinished goes now, by what it holds: nothing, or what was last written there
     * no later than that run wrote it. Anything written there since (another file saved in its place) stays, and so does
     * a place whose provider does not say; a file the person chose to replace and nothing touched always stays.
     */
    static boolean stale(Note note, Long size, Long modified) {
        if (note == null || !note.unfinished()) return false;
        if (size != null && size == 0) return true;
        return modified != null && modified > 0 && modified <= note.written + WRITE_SLACK_MS;
    }

    /**
     * Whether a place picked was made just now by the «save as»: it holds nothing, and its provider does not say it was
     * written before the «save as» was asked for. Anything else is a file the person chose to replace, kept safe.
     */
    static boolean made(Long size, Long modified, long asked) {
        return size != null && size == 0 && (modified == null || modified <= 0 || modified >= asked - MADE_SLACK_MS);
    }

    /** Without the dots and spaces a name may not start or end with. */
    private static String trim(String name) {
        int start = 0;
        int end = name.length();
        while (start < end && trimmed(name.charAt(start))) start++;
        while (end > start && trimmed(name.charAt(end - 1))) end--;
        return name.substring(start, end);
    }

    private static boolean trimmed(char c) {
        return c == '.' || Character.isWhitespace(c) || Character.isSpaceChar(c);
    }
}
