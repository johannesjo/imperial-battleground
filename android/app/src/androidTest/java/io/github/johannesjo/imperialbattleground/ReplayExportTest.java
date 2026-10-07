package io.github.johannesjo.imperialbattleground;

import static org.junit.Assert.*;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Intent;
import android.content.IntentFilter;
import androidx.core.content.FileProvider;
import androidx.lifecycle.Lifecycle;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class ReplayExportTest {
    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();

    private String evaluate(ActivityScenario<MainActivity> scenario, String script) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> value = new AtomicReference<>();
        scenario.onActivity(activity -> activity.getBridge().getWebView().evaluateJavascript(script, result -> {
            value.set(result);
            done.countDown();
        }));
        assertTrue("WebView did not respond", done.await(10, TimeUnit.SECONDS));
        return value.get();
    }

    private void awaitValue(ActivityScenario<MainActivity> scenario, String expression, String expected) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(45);
        String actual;
        do {
            actual = evaluate(scenario, expression);
            if (expected.equals(actual)) return;
            Thread.sleep(100);
        } while (System.nanoTime() < deadline);
        assertEquals(expression, expected, actual);
    }

    private void awaitGame(ActivityScenario<MainActivity> scenario) throws Exception {
        awaitValue(scenario, "Boolean(window.Capacitor?.nativePromise && document.getElementById('export-replay'))", "true");
    }

    private Instrumentation.ActivityMonitor pickerResult(int resultCode, Intent data) throws Exception {
        IntentFilter filter = new IntentFilter(Intent.ACTION_CREATE_DOCUMENT);
        filter.addCategory(Intent.CATEGORY_OPENABLE);
        filter.addDataType("application/json");
        return instrumentation.addMonitor(filter, new Instrumentation.ActivityResult(resultCode, data), true);
    }

    private void save(ActivityScenario<MainActivity> scenario, String filename) throws Exception {
        evaluate(scenario, "window.replayTestResult = null; window.Capacitor.nativePromise('ReplayExport', 'save', "
            + "{filename: '" + filename + "', data: '{\"test\":\"replay ✓\"}'})"
            + ".then(r => window.replayTestResult = r).catch(e => window.replayTestResult = {error: e.message});");
    }

    @Test
    public void gameLoadsWithInsetsAfterBackgrounding() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            awaitGame(scenario);
            awaitValue(scenario, "Boolean(document.querySelector('canvas')?.getContext('2d').getImageData(0,0,1,1).data[3])", "true");
            scenario.moveToState(Lifecycle.State.CREATED);
            scenario.moveToState(Lifecycle.State.RESUMED);
            awaitValue(scenario, "document.querySelector('header').getBoundingClientRect().top > 0", "true");
            awaitValue(scenario, "document.body.getBoundingClientRect().width <= innerWidth", "true");
            evaluate(scenario, "window.frameReady = false; requestAnimationFrame(() => requestAnimationFrame(() => window.frameReady = true));");
            awaitValue(scenario, "window.frameReady", "true");
        }
    }

    @Test
    public void savesUtf8ReplayToSelectedDocument() throws Exception {
        File output = new File(instrumentation.getTargetContext().getCacheDir(), "replay-export-test.json");
        assertTrue(output.exists() || output.createNewFile());
        Intent destination = new Intent().setData(FileProvider.getUriForFile(instrumentation.getTargetContext(),
            "io.github.johannesjo.imperialbattleground.fileprovider", output));
        Instrumentation.ActivityMonitor monitor = pickerResult(Activity.RESULT_OK, destination);
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            awaitGame(scenario);
            save(scenario, "imperial-battle-turn-1.json");
            awaitValue(scenario, "window.replayTestResult", "{\"cancelled\":false}");
            assertEquals(1, monitor.getHits());
            assertEquals("{\"test\":\"replay ✓\"}", new String(Files.readAllBytes(output.toPath()), StandardCharsets.UTF_8));
        } finally {
            instrumentation.removeMonitor(monitor);
            assertTrue(output.delete());
        }
    }

    @Test
    public void cancellingPickerAllowsAnotherSave() throws Exception {
        Instrumentation.ActivityMonitor monitor = pickerResult(Activity.RESULT_CANCELED, null);
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            awaitGame(scenario);
            for (int attempt = 0; attempt < 2; attempt++) {
                save(scenario, "imperial-battle-turn-1.json");
                awaitValue(scenario, "window.replayTestResult", "{\"cancelled\":true}");
            }
            assertEquals(2, monitor.getHits());
        } finally {
            instrumentation.removeMonitor(monitor);
        }
    }

    @Test
    public void invalidFilenameDoesNotOpenPicker() throws Exception {
        Instrumentation.ActivityMonitor monitor = pickerResult(Activity.RESULT_CANCELED, null);
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            awaitGame(scenario);
            save(scenario, "../invalid.json");
            awaitValue(scenario, "window.replayTestResult", "{\"error\":\"Invalid replay file\"}");
            assertEquals(0, monitor.getHits());
        } finally {
            instrumentation.removeMonitor(monitor);
        }
    }
}
