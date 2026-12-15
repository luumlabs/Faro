package com.faro.mobile;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.util.Base64;
import android.webkit.MimeTypeMap;
import android.webkit.WebView;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

// FaroFiles on Android: keeping a file Faro handed over in the chat, and the copy of everything (ui/src/api/keep-file.ts).
//
// pick({ name, mime }) asks Android where to keep it, with the system's own «save as» (ACTION_CREATE_DOCUMENT: Downloads,
// the phone's folders, a storage app), one at a time, and resolves with that place's { id }, or with no id when it was
// closed. download({ id, url, headers }) then fetches the file straight into that place, telling the page how much has
// come (`progress` events: { id, part } with part 0–1); write({ id, data }) puts there bytes the page already holds (a
// picture on screen); forget({ id }) gives the place up.
//
// What a place held is kept safe. A new one the «save as» made goes again when it is not filled whole; a file the person
// chose to replace stays as it was until the new one has come whole (held meanwhile in the app's cache). What is picked
// is written down until it is filled, with when it was last written to, so what an app closed in between left behind (an
// empty place, a file cut off while it was written) goes at the app's next start, unless something was written there
// since. A refusal says why with a code (REFUSED, with the base's status and answer; UNWRITABLE; CUT; BUSY…) for the
// page to say it in the person's language. Nothing here holds the whole file in memory, and nothing it carries (the
// address, the token, a proof) is written anywhere. The iPhone's side is mobile/ios/App/App/FaroFiles.swift.
@CapacitorPlugin(name = "FaroFiles")
public final class FaroFilesPlugin extends Plugin {
    /** How long a picked place waits to be filled (the page may ask for a fingerprint in between) before it is given up. */
    private static final long PICKED_MS = 10 * 60 * 1000;
    /** A minute without a byte is a failure, never a short file. */
    private static final int QUIET_MS = 60_000;
    /** How much of the base's answer goes back when it is not the file: its sentence of why. */
    private static final int ANSWER_BYTES = 16 * 1024;
    /** Where the places picked and not yet filled are written down. */
    private static final String PENDING = "faro.files.pending";
    /** A download held in the app's cache before it replaces a file: this run's carry RUN after it. */
    private static final String HELD = "faro-keep-";
    /**
     * This run of the app, in its notes and its cache: what an earlier run left is told apart from what is in the works
     * now, whichever instance of the plugin picked it (an activity may come and go within one run).
     */
    private static final String RUN = UUID.randomUUID().toString();
    /** How often the note of a place being written says when it was last written to. */
    private static final long TOUCH_MS = 1000;
    private static final int GRANTED = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;

    private final ExecutorService workers = Executors.newCachedThreadPool();
    private final ScheduledExecutorService timers = Executors.newSingleThreadScheduledExecutor();
    private final Map<String, Picked> places = new ConcurrentHashMap<>();
    private final AtomicBoolean picking = new AtomicBoolean(false);
    /** When the «save as» was asked for: a place it made was written no earlier. */
    private volatile long asked;
    /** Whether the page is watched, from the plugin's first start. */
    private boolean watching;
    private SharedPreferences pending;

    /** A place picked: made just now by the «save as» (empty), or a file the person chose to replace. */
    private static final class Picked {
        final Uri place;
        final boolean made;

        Picked(Uri place, boolean made) {
            this.place = place;
            this.made = made;
        }
    }

    /** Why a place could not be filled, for the page: a code, and for REFUSED the base's status and answer. */
    private static final class Failed extends Exception {
        final String code;
        final JSObject data;

        Failed(String code, String message, JSObject data) {
            super(message);
            this.code = code;
            this.data = data;
        }

        Failed(String code, String message) {
            this(code, message, null);
        }
    }

    private interface Work {
        void run(Filling filling) throws Exception;
    }

    /** A place being filled: `opened` once it is cut open to be written, from when what it held is gone. */
    private final class Filling {
        final String id;
        final Picked chosen;
        volatile boolean opened;

        Filling(String id, Picked chosen) {
            this.id = id;
            this.chosen = chosen;
        }

        /**
         * The place, cut open to be written, and then written down as such before its first byte: an app closed in
         * between leaves at worst a file cut short that is kept, never a whole one that goes.
         */
        OutputStream open() throws Failed {
            OutputStream out;
            try {
                out = getContext().getContentResolver().openOutputStream(chosen.place, "wt");
            } catch (Exception e) {
                out = null;
            }
            if (out == null) throw new Failed("UNWRITABLE", "The place cannot be written.");
            opened = true;
            note(id, chosen, true, true);
            return out;
        }

        /** Its note says it was written to just now (not waited for: the next one follows). */
        void touch() {
            note(id, chosen, true, false);
        }
    }

    @Override public void load() {
        pending = getContext().getSharedPreferences(PENDING, Context.MODE_PRIVATE);
        // What an earlier run left (closed with a place picked, or while a file was written): read now, before anything
        // new is picked, and removed off this thread. What this run has in the works is its own.
        Map<String, KeptFiles.Note> notes = new HashMap<>();
        for (Map.Entry<String, ?> entry : pending.getAll().entrySet()) {
            KeptFiles.Note note = KeptFiles.read(entry.getValue() instanceof String ? (String) entry.getValue() : null);
            if (note == null || !RUN.equals(note.run)) notes.put(entry.getKey(), note);
        }
        File[] held = getContext().getCacheDir().listFiles((dir, name) -> name.startsWith(HELD) && !name.startsWith(HELD + RUN));
        if (!notes.isEmpty() || (held != null && held.length > 0)) run(() -> leftovers(notes, held));
    }

    @Override protected void handleOnStart() {
        super.handleOnStart();
        // A page that starts again (reloaded, or another one) will not fill what the one before it picked. Watched from
        // here, once, and not from load(): once built, the bridge keeps only the listeners it was built with.
        if (watching) return;
        watching = true;
        getBridge().addWebViewListener(new WebViewListener() {
            @Override public void onPageStarted(WebView view) {
                for (String id : places.keySet()) give(id);
            }
        });
    }

    @PluginMethod public void pick(PluginCall call) {
        // One «save as» at a time: Android answers only the last one asked for.
        if (!picking.compareAndSet(false, true)) {
            call.reject("Another place is being picked.", "BUSY");
            return;
        }
        String name = KeptFiles.name(call.getString("name", ""));
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mimeFor(call.getString("mime"), name))
            .putExtra(Intent.EXTRA_TITLE, name);
        asked = System.currentTimeMillis();
        try {
            startActivityForResult(call, intent, "picked");
        } catch (ActivityNotFoundException e) {
            picking.set(false);
            getBridge().releaseCall(call);
            call.reject("This device has no «save as».", "NO_PICKER");
        }
    }

    @ActivityCallback private void picked(PluginCall call, ActivityResult result) {
        picking.set(false);
        Intent data = result.getData();
        Uri place = result.getResultCode() == Activity.RESULT_OK && data != null ? data.getData() : null;
        // Asked for by a page that is gone (the app closed in between, or the page started again and the bridge let go of
        // the calls it kept): nothing will fill what was picked.
        boolean orphan = call == null || PluginCall.CALLBACK_ID_DANGLING.equals(call.getCallbackId()) || getBridge().getSavedCall(call.getCallbackId()) == null;
        // Kept by startActivityForResult for this answer, and done with now.
        if (call != null) getBridge().releaseCall(call);
        if (place == null) {
            if (call != null) call.resolve(new JSObject());
            return;
        }
        long since = asked;
        // What the place holds is asked off this thread (a storage app may take its time); the answer comes after.
        boolean started = run(() -> {
            Long[] state = state(place);
            Picked chosen = new Picked(place, KeptFiles.made(state[0], state[1], since));
            if (orphan) {
                drop(null, chosen, false);
                return;
            }
            String id = UUID.randomUUID().toString();
            hold(place);
            note(id, chosen, false, true);
            places.put(id, chosen);
            try {
                timers.schedule(() -> give(id), PICKED_MS, TimeUnit.MILLISECONDS);
            } catch (RejectedExecutionException ignored) {
            }
            JSObject answer = new JSObject();
            answer.put("id", id);
            call.resolve(answer);
        });
        if (!started && !orphan) call.resolve(new JSObject());
    }

    @PluginMethod public void download(PluginCall call) {
        String id = call.getString("id", "");
        URL url = KeptFiles.address(call.getString("url"));
        JSObject headers = call.getObject("headers", new JSObject());
        if (url == null) {
            give(id);
            call.reject("Not a file address.", "NO_ADDRESS");
            return;
        }
        fill(call, id, "CUT", filling -> fetch(filling, url, headers));
    }

    @PluginMethod public void write(PluginCall call) {
        String id = call.getString("id", "");
        String data = call.getString("data");
        if (data == null) {
            give(id);
            call.reject("Nothing to keep.", "NOTHING");
            return;
        }
        fill(call, id, "UNWRITABLE", filling -> {
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            try (OutputStream out = filling.open()) {
                out.write(bytes);
            }
        });
    }

    @PluginMethod public void forget(PluginCall call) {
        give(call.getString("id", ""));
        call.resolve();
    }

    /**
     * Fills a picked place off the plugin's thread: the call resolves once the file is there whole; else it says why
     * (`otherwise`, unless the work said), and the place goes or stays as it was (drop).
     */
    private void fill(PluginCall call, String id, String otherwise, Work work) {
        Picked chosen = places.remove(id);
        if (chosen == null) {
            call.reject("No place to keep the file.", "NO_PLACE");
            return;
        }
        Filling filling = new Filling(id, chosen);
        boolean started = run(() -> {
            try {
                work.run(filling);
            } catch (Exception e) {
                drop(id, chosen, filling.opened);
                Failed failed = e instanceof Failed ? (Failed) e : new Failed(otherwise, "Could not keep the file.");
                call.reject(failed.getMessage(), failed.code, failed.data);
                return;
            }
            // Whole: nothing after this point gives the place up.
            done(id, chosen.place);
            call.resolve();
        });
        // Its note stays: the app's next start removes what this one could not.
        if (!started) call.reject("Could not keep the file.", otherwise);
    }

    private void fetch(Filling filling, URL url, JSObject headers) throws Exception {
        // Straight to the base, never through a proxy the network sets: the token and the proof go nowhere else.
        HttpURLConnection connection = (HttpURLConnection) url.openConnection(Proxy.NO_PROXY);
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(QUIET_MS);
            connection.setReadTimeout(QUIET_MS);
            // The bytes as the base sends them: their length is what the page is told how much of has come.
            connection.setRequestProperty("Accept-Encoding", "identity");
            for (Iterator<String> names = headers.keys(); names.hasNext(); ) {
                String header = names.next();
                String value = headers.getString(header);
                if (value != null) connection.setRequestProperty(header, value);
            }
            int status = connection.getResponseCode();
            if (status != 200) throw refused(status, connection);
            long total = connection.getContentLengthLong();
            try (InputStream in = connection.getInputStream()) {
                if (filling.chosen.made) {
                    try (OutputStream out = filling.open()) {
                        pour(in, out, total, filling.id, filling);
                    }
                    return;
                }
                // A file being replaced stays as it was until the new one is here whole.
                File held = File.createTempFile(HELD + RUN + "-", ".part", getContext().getCacheDir());
                try {
                    try (OutputStream out = new FileOutputStream(held)) {
                        pour(in, out, total, filling.id, null);
                    }
                    try (InputStream from = new FileInputStream(held); OutputStream out = filling.open()) {
                        pour(from, out, held.length(), null, filling);
                    }
                } finally {
                    held.delete();
                }
            }
        } finally {
            connection.disconnect();
        }
    }

    /**
     * Copies `in` to `out` a piece at a time. With an `id`, tells the page how much of `total` has come; with `into`
     * (the place itself is being written), keeps its note saying when it was last written to, a second at a time.
     */
    private void pour(InputStream in, OutputStream out, long total, String id, Filling into) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        long done = 0;
        int told = -1;
        long touched = System.currentTimeMillis();
        for (int read; (read = in.read(buffer)) != -1; ) {
            out.write(buffer, 0, read);
            done += read;
            if (id != null && total > 0) {
                // A hundred steps at most: the page is told when the percent changes.
                int percent = (int) Math.min(100, done * 100 / total);
                if (percent != told) {
                    told = percent;
                    tell(id, Math.min(1.0, (double) done / total));
                }
            }
            if (into != null && System.currentTimeMillis() - touched >= TOUCH_MS) {
                touched = System.currentTimeMillis();
                into.touch();
            }
        }
        if (total >= 0 && done != total) throw new IOException("The file did not come whole.");
    }

    /** How much of `id` has come, told on the plugin's own thread, where its listeners are kept; never a failure. */
    private void tell(String id, double part) {
        JSObject event = new JSObject();
        event.put("id", id);
        event.put("part", part);
        try {
            getBridge().execute(() -> {
                try {
                    notifyListeners("progress", event);
                } catch (RuntimeException ignored) {
                }
            });
        } catch (RuntimeException ignored) {
        }
    }

    /** The base's answer instead of the file: its status and the start of what it said, for the page to say why. */
    private static Failed refused(int status, HttpURLConnection connection) {
        JSObject data = new JSObject();
        data.put("status", status);
        data.put("body", start(connection.getErrorStream()));
        return new Failed("REFUSED", "The base did not hand the file over.", data);
    }

    /** The first ANSWER_BYTES of an answer, as text. */
    private static String start(InputStream in) {
        if (in == null) return "";
        try (InputStream body = in) {
            byte[] buffer = new byte[ANSWER_BYTES];
            int filled = 0;
            for (int read; filled < buffer.length && (read = body.read(buffer, filled, buffer.length - filled)) != -1; ) filled += read;
            return new String(buffer, 0, filled, StandardCharsets.UTF_8);
        } catch (IOException e) {
            return "";
        }
    }

    /** Gives a picked place up, off the thread that asked; if it cannot be now, the app's next start does. */
    private void give(String id) {
        Picked chosen = places.remove(id);
        if (chosen != null) run(() -> drop(id, chosen, false));
    }

    /** Done with a place not filled: it goes if the «save as» made it or it was cut open; else it stays as it was. */
    private void drop(String id, Picked chosen, boolean opened) {
        if (chosen.made || opened) remove(chosen.place);
        done(id, chosen.place);
    }

    /** Nothing about a place is kept any longer: neither its note nor the hold on it. */
    private void done(String id, Uri place) {
        if (id != null) pending.edit().remove(id).commit();
        release(place);
    }

    /**
     * Writes a place down until it is filled: made by the «save as» or being replaced, whether it is cut open, this run
     * and the time; `now` waits until it is on the device.
     */
    private void note(String id, Picked chosen, boolean opened, boolean now) {
        SharedPreferences.Editor edit = pending.edit().putString(id, KeptFiles.note(chosen.made, opened, RUN, System.currentTimeMillis(), chosen.place.toString()));
        if (now) edit.commit();
        else edit.apply();
    }

    /**
     * What an earlier run left: a place it made or cut open and never finished goes, unless something was written there
     * since; a file it never touched stays.
     */
    private void leftovers(Map<String, KeptFiles.Note> notes, File[] held) {
        for (Map.Entry<String, KeptFiles.Note> entry : notes.entrySet()) {
            KeptFiles.Note note = entry.getValue();
            if (note != null) {
                Uri place = Uri.parse(note.place);
                if (note.unfinished()) {
                    Long[] state = state(place);
                    if (KeptFiles.stale(note, state[0], state[1])) remove(place);
                }
                release(place);
            }
            pending.edit().remove(entry.getKey()).commit();
        }
        if (held != null) {
            for (File part : held) part.delete();
        }
    }

    /** What a place holds, as its provider says: its size and when it was last written to (each null when it does not say). */
    private Long[] state(Uri place) {
        String[] columns = { DocumentsContract.Document.COLUMN_SIZE, DocumentsContract.Document.COLUMN_LAST_MODIFIED };
        try (Cursor row = getContext().getContentResolver().query(place, columns, null, null, null)) {
            if (row == null || !row.moveToFirst()) return new Long[] { null, null };
            return new Long[] { row.isNull(0) ? null : row.getLong(0), row.isNull(1) ? null : row.getLong(1) };
        } catch (Exception e) {
            return new Long[] { null, null };
        }
    }

    /** Held across a restart of the app, so that what is left there can still be removed. */
    private void hold(Uri place) {
        try {
            getContext().getContentResolver().takePersistableUriPermission(place, GRANTED);
        } catch (Exception ignored) {
        }
    }

    private void release(Uri place) {
        try {
            getContext().getContentResolver().releasePersistableUriPermission(place, GRANTED);
        } catch (Exception ignored) {
        }
    }

    private void remove(Uri place) {
        try {
            DocumentsContract.deleteDocument(getContext().getContentResolver(), place);
        } catch (Exception ignored) {
        }
    }

    /** Off the thread that asked, on the plugin's workers; false once they are gone (its activity ended). */
    private boolean run(Runnable work) {
        try {
            workers.execute(work);
            return true;
        } catch (RejectedExecutionException e) {
            return false;
        }
    }

    @Override protected void handleOnDestroy() {
        // No page of this activity will fill what it picked: given up now, before the workers stop taking work.
        for (String id : places.keySet()) give(id);
        timers.shutdownNow();
        workers.shutdown();
    }

    private static String mimeFor(String given, String name) {
        String declared = KeptFiles.type(given);
        if (declared != null) return declared;
        int dot = name.lastIndexOf('.');
        String guessed = dot < 0 ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(dot + 1).toLowerCase(Locale.ROOT));
        return guessed != null ? guessed : "application/octet-stream";
    }
}
