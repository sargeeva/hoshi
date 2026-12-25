package app.hoshi.android;

import android.content.Context;
import android.util.AttributeSet;
import android.view.View;

import com.getcapacitor.CapacitorWebView;

/**
 * The app's page. The web view freezes a page that has been out of sight for
 * a minute; while casting the page is the remote (watch progress, the next
 * episode), so it is told that it is still visible.
 */
public class HoshiWebView extends CapacitorWebView {
    private static HoshiWebView current;
    private static boolean keepRunning = false;

    private int windowVisibility = View.VISIBLE;

    public HoshiWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
        current = this;
    }

    /** on the main thread */
    static void setKeepRunning(boolean on) {
        keepRunning = on;
        if (current != null) current.tellPage();
    }

    @Override
    protected void onWindowVisibilityChanged(int visibility) {
        windowVisibility = visibility;
        tellPage();
    }

    private void tellPage() {
        super.onWindowVisibilityChanged(keepRunning ? View.VISIBLE : windowVisibility);
    }
}
