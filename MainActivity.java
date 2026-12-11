package fr.suivisante.carnet;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        /* module maison : son des rappels selon le mode vibreur / muet */
        registerPlugin(SonRappelPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
