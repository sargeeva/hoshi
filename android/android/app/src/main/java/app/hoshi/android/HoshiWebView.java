package app.hoshi.android;

import android.content.Context;
import android.util.AttributeSet;
import android.view.View;

import com.getcapacitor.CapacitorWebView;

import java.util.HashSet;
import java.util.Set;

/**
 * The app's page. The web view freezes a page that has been out of sight for
 * a minute; while casting the page is the remote (watch progress, the next
 * episode), and while downloading it finds the next one, so it is told that
 * it is still visible.
 */
public class HoshiWebView extends CapacitorWebView {
    private static HoshiWebView current;
    /** what needs the page right now */
    private static final Set<String> reasons = new HashSet<>();

    private int windowVisibility = View.VISIBLE;

    public HoshiWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
        current = this;
    }

    /** on the main thread */
    static void setKeepRunning(String reason, boolean on) {
        if (on) reasons.add(reason);
        else reasons.remove(reason);
        if (current != null) current.tellPage();
    }

    @Override
    protected void onWindowVisibilityChanged(int visibility) {
        windowVisibility = visibility;
        tellPage();
    }

    private void tellPage() {
        super.onWindowVisibilityChanged(!reasons.isEmpty() ? View.VISIBLE : windowVisibility);
    }
}
