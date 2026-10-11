package io.github.johannesjo.imperialbattleground;

import com.getcapacitor.BridgeActivity;
import android.os.Bundle;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ReplayExportPlugin.class);
        registerPlugin(RankedIdentityPlugin.class);
        registerPlugin(TurnAlertsPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
