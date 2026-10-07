package io.github.johannesjo.imperialbattleground;

import android.app.Activity;
import android.content.Intent;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "ReplayExport")
public class ReplayExportPlugin extends Plugin {
    private volatile boolean saving;

    @PluginMethod
    public void save(PluginCall call) {
        String data = call.getString("data");
        String filename = call.getString("filename");
        if (data == null || filename == null || !filename.matches("imperial-battle-turn-[0-9]+\\.json")) {
            call.reject("Invalid replay file");
            return;
        }
        if (saving) {
            call.reject("A replay save is already open");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("application/json")
            .putExtra(Intent.EXTRA_TITLE, filename);
        saving = true;
        try {
            startActivityForResult(call, intent, "replaySaved");
        } catch (RuntimeException error) {
            saving = false;
            call.reject("Could not open the file picker", error);
        }
    }

    @ActivityCallback
    private void replaySaved(PluginCall call, ActivityResult result) {
        saving = false;
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK) {
            call.resolve(new JSObject().put("cancelled", true));
            return;
        }
        Intent document = result.getData();
        if (document == null || document.getData() == null) {
            call.reject("No destination file was returned");
            return;
        }
        getBridge().execute(() -> {
            try (OutputStream stream = getContext().getContentResolver().openOutputStream(document.getData(), "wt")) {
                if (stream == null) throw new IOException("Could not open the destination file");
                stream.write(call.getString("data", "").getBytes(StandardCharsets.UTF_8));
            } catch (IOException | SecurityException error) {
                call.reject("Could not save the replay", error);
                return;
            }
            call.resolve(new JSObject().put("cancelled", false));
        });
    }
}
