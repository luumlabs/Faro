package com.faro.mobile;

import org.junit.Test;
import static org.junit.Assert.*;

public class KeptFilesTest {
    @Test public void aNameKeepsItsLastPartAndNeverBecomesAPath() {
        assertEquals("informe.pdf", KeptFiles.name("informe.pdf"));
        assertEquals("b.txt", KeptFiles.name("../a/b.txt"));
        assertEquals("b.txt", KeptFiles.name("/a/b.txt/"));
        assertEquals("nota-1.txt", KeptFiles.name("nota:1.txt"));
        assertEquals("oculto", KeptFiles.name(" .oculto. "));
        for (String nothing : new String[] {"", " .. ", "///", null}) assertEquals("archivo", KeptFiles.name(nothing));
        String cut = KeptFiles.name("a".repeat(200) + ".pdf");
        assertEquals(120, cut.length());
        assertTrue("a long name keeps its extension, so the file still opens", cut.endsWith(".pdf"));
        assertEquals("a".repeat(115) + ".pdf", KeptFiles.name("a".repeat(115) + " " + "c".repeat(100) + ".pdf"));
        String dotted = KeptFiles.name("v1." + "b".repeat(200));
        assertEquals(120, dotted.length());
        assertTrue("a long tail after a dot is part of the name", dotted.startsWith("v1.bbb"));
        String faces = KeptFiles.name("\uD83D\uDE00".repeat(130));
        assertEquals(120, faces.codePointCount(0, faces.length()));
        assertFalse(Character.isHighSurrogate(faces.charAt(faces.length() - 1)));
    }

    @Test public void aNoteSaysHowAPlaceWasPickedByWhichRunWhenItWasLastWrittenAndWhere() {
        String place = "content://com.android.providers.downloads.documents/document/42";
        String run = "5f0c1e2a-run";
        assertEquals("m-" + run + "\n1700000000000\n" + place, KeptFiles.note(true, false, run, 1_700_000_000_000L, place));
        for (boolean made : new boolean[] {true, false}) {
            for (boolean opened : new boolean[] {true, false}) {
                KeptFiles.Note note = KeptFiles.read(KeptFiles.note(made, opened, run, 1234L, place));
                assertNotNull(note);
                assertEquals(place, note.place);
                assertEquals(run, note.run);
                assertEquals(1234L, note.written);
                assertEquals(made + "/" + opened, made || opened, note.unfinished());
            }
        }
        for (String other : new String[] {"", "m-", "x-" + run + "\n1\n" + place, "mx" + run + "\n1\n" + place, "m-" + place,
                "m-" + run + "\nlater\n" + place, "m-\n1\n" + place, "m-" + run + "\n1\n", null}) {
            assertNull(other, KeptFiles.read(other));
        }
    }

    @Test public void whatARunLeftUnfinishedGoesUnlessSomethingWasWrittenThereSince() {
        String place = "content://com.android.externalstorage.documents/document/primary%3ADownload%2Finforme.pdf";
        long written = 1_700_000_000_000L;
        KeptFiles.Note cut = KeptFiles.read(KeptFiles.note(false, true, "old", written, place));
        KeptFiles.Note empty = KeptFiles.read(KeptFiles.note(true, false, "old", written, place));
        KeptFiles.Note untouched = KeptFiles.read(KeptFiles.note(false, false, "old", written, place));
        // Nothing in it, or nothing written there after this run's last bytes: it goes.
        assertTrue(KeptFiles.stale(empty, 0L, null));
        assertTrue(KeptFiles.stale(cut, 0L, written + 3_600_000));
        assertTrue(KeptFiles.stale(cut, 5_000_000L, written + 4_000));
        assertTrue(KeptFiles.stale(cut, null, written - 1));
        // Another file saved in its place afterwards (the person's own, from elsewhere) stays.
        assertFalse(KeptFiles.stale(cut, 5_000_000L, written + 3_600_000));
        // A provider that does not say: kept, at worst a file cut short.
        assertFalse(KeptFiles.stale(cut, 5_000_000L, null));
        assertFalse(KeptFiles.stale(cut, null, null));
        assertFalse(KeptFiles.stale(cut, 5_000_000L, 0L));
        // A file the person chose to replace and nothing touched stays, whatever it holds.
        assertFalse(KeptFiles.stale(untouched, 0L, written));
        assertFalse(KeptFiles.stale(null, 0L, written));
    }

    @Test public void onlyAnEmptyPlaceMadeSinceTheSaveAsWasAskedForIsTakenAsMadeByIt() {
        long asked = 1_700_000_000_000L;
        assertTrue(KeptFiles.made(0L, asked + 20_000, asked));
        assertTrue(KeptFiles.made(0L, null, asked));
        assertTrue(KeptFiles.made(0L, asked - 30_000, asked));
        // A file the person chose to replace: it holds something, its size is unknown, or it was written long before.
        assertFalse(KeptFiles.made(12L, asked + 20_000, asked));
        assertFalse(KeptFiles.made(null, asked + 20_000, asked));
        assertFalse(KeptFiles.made(0L, asked - 86_400_000L, asked));
    }

    @Test public void onlyAWebAddressIsFetched() {
        assertNotNull(KeptFiles.address("http://127.0.0.1:4321/api/files/f_1"));
        assertNotNull(KeptFiles.address("https://base.example/api/export"));
        for (String other : new String[] {"file:///data/data/com.faro.mobile/files/x", "content://media/external/1",
                "javascript:alert(1)", "http:///api/files/f_1", "not an address", "", null}) {
            assertNull(other, KeptFiles.address(other));
        }
    }

    @Test public void aTypeIsTakenOnlyWhenItIsOne() {
        assertEquals("application/pdf", KeptFiles.type("application/pdf"));
        assertEquals("text/plain", KeptFiles.type(" Text/Plain; charset=utf-8"));
        for (String other : new String[] {"pdf", "a/b/c", "text/plain\nX-Other: 1", "", null}) assertNull(other, KeptFiles.type(other));
    }
}
