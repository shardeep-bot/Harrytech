package com.harrytech.iptv;

import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.TransferListener;

/**
 * What the provider really sent for a film or episode. Some answer "fine" with an empty page when they do not have the
 * title: the player then finds no known format in it, which is not the same as a damaged file. Nothing is refused here.
 */
@UnstableApi
final class Served implements TransferListener {
    private volatile String type = "";
    private volatile long bytes;

    void watch(DefaultHttpDataSource.Factory http) {
        http.setContentTypePredicate(t -> { type = t == null ? "" : t.toLowerCase(java.util.Locale.ROOT); return true; });
        http.setTransferListener(this);
    }

    /** the reason the player gave, or "empty" when no video came at all */
    String reason(String why) {
        return why.equals("format") && (bytes == 0 || type.startsWith("text/html") || type.startsWith("application/json")) ? "empty" : why;
    }

    @Override public void onTransferInitializing(DataSource source, DataSpec spec, boolean network) { type = ""; bytes = 0; }
    @Override public void onTransferStart(DataSource source, DataSpec spec, boolean network) { }
    @Override public void onBytesTransferred(DataSource source, DataSpec spec, boolean network, int n) { bytes += n; }
    @Override public void onTransferEnd(DataSource source, DataSpec spec, boolean network) { }
}
